import { useCallback, useEffect, useState } from "react";
import type { ConfigInspectResult, RuntimeInfo } from "@hermes/protocol";
import {
  fetchPeRuntimeInfo,
  hasPeRescueIpc,
  inspectConfigYaml,
  readOfflineProxyStatus,
  resolveRollbackCandidate,
} from "@/lib/pe-rescue-bridge";
import type { NetworkProxyStatus } from "@/lib/tauri-bridge";
import { PeAdvancedDrawer } from "./pe-advanced-drawer";
import { PeAiHelpCard } from "./pe-ai-help-card";
import { PePrimaryCard } from "./pe-primary-card";
import s from "./pe-rescue.module.css";

export interface PeRescueHomeProps {
  mode?: "failure" | "offline";
}

export function PeRescueHome({ mode = "failure" }: PeRescueHomeProps) {
  const [configInspect, setConfigInspect] = useState<ConfigInspectResult | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo | null>(null);
  const [proxyStatus, setProxyStatus] = useState<NetworkProxyStatus | null>(null);
  const [skipTargeted, setSkipTargeted] = useState(false);

  const loadOfflineState = useCallback(async () => {
    const canInspect = hasPeRescueIpc();
    const [configRes, infoRes, proxyRes] = await Promise.allSettled([
      canInspect ? inspectConfigYaml() : Promise.resolve(null),
      fetchPeRuntimeInfo(),
      readOfflineProxyStatus(),
    ]);
    if (configRes.status === "fulfilled") setConfigInspect(configRes.value);
    if (infoRes.status === "fulfilled") setRuntimeInfo(infoRes.value);
    if (proxyRes.status === "fulfilled") setProxyStatus(proxyRes.value);
  }, []);

  useEffect(() => {
    void loadOfflineState();
  }, [loadOfflineState]);

  const rollbackCandidate = resolveRollbackCandidate(runtimeInfo);
  const hasTargetedIssue =
    !skipTargeted &&
    (configInspect?.configValid === false ||
      (runtimeInfo?.supervisorPaused === true && rollbackCandidate !== null));

  const heroTitle = mode === "offline" ? "Hermes 当前未运行" : "Hermes 暂时没能打开";
  const heroSubtitle =
    mode === "offline"
      ? "你的聊天记录、记忆和设置都安全留在电脑上，随时可以重新打开或先做数据备份。"
      : "你的聊天记录、记忆和设置都安全留在电脑上，不会丢失。按下面步骤一般 1 分钟就能恢复。";

  return (
    <main className={s.canvas}>
      <div className={s.column}>
        <header className={s.hero}>
          <div className={s.heroTagRow}>
            <span className={`${s.pill} ${hasTargetedIssue ? s.pillWarn : s.pillOk}`}>
              <span
                className={`${s.dot} ${hasTargetedIssue ? s.dotWarn : s.dotOk}`}
                aria-hidden="true"
              />
              <span>
                {hasTargetedIssue ? "已找到原因 · 可一键修复" : "聊天记录与记忆安全保留"}
              </span>
            </span>
          </div>
          <h1 className={s.heroTitle}>{heroTitle}</h1>
          <p className={s.heroSubtitle}>{heroSubtitle}</p>
        </header>

        <PePrimaryCard
          mode={mode}
          configInspect={configInspect}
          runtimeInfo={runtimeInfo}
          proxyStatus={proxyStatus}
          skipTargeted={skipTargeted}
          onSkipTargeted={() => setSkipTargeted(true)}
          onRefreshState={loadOfflineState}
        />

        <PeAiHelpCard />

        <PeAdvancedDrawer
          runtimeInfo={runtimeInfo}
          proxyStatus={proxyStatus}
          onRefreshState={loadOfflineState}
        />
      </div>
    </main>
  );
}
