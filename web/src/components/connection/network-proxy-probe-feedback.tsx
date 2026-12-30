import type { CoreNetworkProxyProbeResult } from "@hermes/protocol";
import { Badge } from "@hermes/shared-ui";
import type { NetworkProxyTestResult } from "@/lib/tauri-bridge";
import {
  describeProbeRoute,
  describeProbeStatus,
  describeTargetLabel,
} from "./network-proxy-model";
import s from "./network-proxy-section.module.css";

type ProbeResultItem = NetworkProxyTestResult | CoreNetworkProxyProbeResult;

export interface NetworkProxyProbeFeedbackProps {
  results: readonly ProbeResultItem[];
  sourceLabel: string;
  testId?: string;
}

export function NetworkProxyProbeFeedback({
  results,
  sourceLabel,
  testId,
}: NetworkProxyProbeFeedbackProps) {
  if (results.length === 0) return null;

  return (
    <div className={s.probeList} data-testid={testId} aria-live="polite">
      {results.map((item) => {
        const status = describeProbeStatus(item.status, item.httpStatus);
        return (
          <div key={`${sourceLabel}-${item.target}`} className={s.probeItem}>
            <div className={s.probeHead}>
              <div className={s.probeMeta}>
                <span className={s.probeTarget}>{describeTargetLabel(item.target)}</span>
                <Badge tone={status.tone} size="sm">
                  {status.label}
                </Badge>
                <Badge tone="neutral" variant="outline" size="sm">
                  {describeProbeRoute(item.route)}
                </Badge>
              </div>
              <div className={s.probeMeta}>
                {typeof item.httpStatus === "number" ? (
                  <span className={s.probeMono}>HTTP {item.httpStatus}</span>
                ) : null}
                <span className={s.probeMono}>{item.elapsedMs} ms</span>
              </div>
            </div>
            <p className={s.probeDetail}>{status.detail}</p>
          </div>
        );
      })}
    </div>
  );
}
