import { useState } from "react";
import type { CoreNetworkProxyProbeResult, NetworkProxyProbeTarget } from "@hermes/protocol";
import { ImRefreshIcon, SysShieldOkIcon } from "@hermes/icons";
import { Alert, Badge, Button, LoadingIndicator, SegmentedControl } from "@hermes/shared-ui";
import type { CoreNetworkProxyState } from "@/hooks/use-network-proxy";
import {
  CORE_STACK_DESCRIPTORS,
  PROXY_TEST_TARGETS,
  describeConflictSource,
  formatProtocolList,
} from "./network-proxy-model";
import { NetworkProxyProbeFeedback } from "./network-proxy-probe-feedback";
import s from "./network-proxy-section.module.css";

export interface NetworkProxyStackMatrixProps {
  coreState: CoreNetworkProxyState;
  hasCoreConflicts: boolean;
  coreProbeResults: Partial<Record<NetworkProxyProbeTarget, CoreNetworkProxyProbeResult>>;
  probingCoreTarget: NetworkProxyProbeTarget | null;
  coreProbeError: string | null;
  onRefresh: () => void;
  onProbeCore: (target: NetworkProxyProbeTarget) => void;
}

const MODE_LABELS: Record<"system" | "manual" | "direct", string> = {
  system: "跟随系统",
  manual: "手动配置",
  direct: "直连",
};

export function NetworkProxyStackMatrix({
  coreState,
  hasCoreConflicts,
  coreProbeResults,
  probingCoreTarget,
  coreProbeError,
  onRefresh,
  onProbeCore,
}: NetworkProxyStackMatrixProps) {
  const [selectedTarget, setSelectedTarget] = useState<NetworkProxyProbeTarget>("duckduckgo");
  const probeList = Object.values(coreProbeResults).filter(
    (item): item is CoreNetworkProxyProbeResult => Boolean(item),
  );

  return (
    <div className={s.stackCard} data-testid="network-proxy-core-matrix">
      <div className={s.cardHeader}>
        <div className={s.cardHeading}>
          <h4 className={s.cardTitle}>内核侧代理状态与按栈支持</h4>
          <p className={s.cardSub}>
            实时读取运行中内核上报的各网络栈代理能力；仅显示安全摘要，不回传代理地址或凭据。
          </p>
        </div>
        {coreState.kind === "ready" || coreState.kind === "error" ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
            onClick={onRefresh}
          >
            刷新
          </Button>
        ) : null}
      </div>

      {coreState.kind === "offline" ? (
        <p className={s.mutedNote}>
          当前内核未运行，暂不展示内核侧按栈状态。桌面端代理配置与草稿连通性测试仍可正常操作。
        </p>
      ) : null}

      {coreState.kind === "unsupported" ? (
        <p className={s.mutedNote} data-testid="core-proxy-unsupported">
          当前内核版本暂未上报按栈代理状态，不影响桌面端代理保存与草稿连通性测试。
        </p>
      ) : null}

      {coreState.kind === "loading" || coreState.kind === "idle" ? (
        <div className={s.infoValue}>
          <LoadingIndicator size="xs" />
          <span className={s.mutedNote}>正在读取内核按栈代理状态…</span>
        </div>
      ) : null}

      {coreState.kind === "error" ? (
        <p className={s.mutedNote}>
          暂时无法获取内核侧代理状态，可稍后点击右上角刷新重试。
        </p>
      ) : null}

      {coreState.kind === "ready" ? (
        <>
          <div className={s.metaChips}>
            <Badge tone="neutral" variant="soft" size="sm">
              内核模式：{MODE_LABELS[coreState.data.mode]}
            </Badge>
            <Badge tone="neutral" variant="outline" size="sm">
              当前协议：{coreState.data.effectiveScheme ? coreState.data.effectiveScheme.toUpperCase() : "未指定"}
            </Badge>
            <Badge tone="neutral" variant="outline" size="sm">
              托管版本：{coreState.data.managedVersion ? `v${coreState.data.managedVersion}` : "非托管"}
            </Badge>
            {coreState.data.loopbackEnforced ? (
              <Badge tone="success" variant="soft" size="sm">
                <SysShieldOkIcon size={12} aria-hidden="true" />
                本机回环已强制直连
              </Badge>
            ) : null}
          </div>

          {coreState.data.conflicts.length > 0 ? (
            <Alert tone="warning" size="sm" title="检测到手动环境变量覆盖" data-testid="core-proxy-conflicts">
              <p>
                内核已暂停接管并禁止代测，请按需清理 <code>.env</code> 或系统环境后重启内核。
              </p>
              <div className={s.conflictList}>
                {coreState.data.conflicts.map((item) => (
                  <span key={`${item.source}-${item.key}`} className={s.conflictKey}>
                    <span>{item.key}</span>
                    <span className={s.conflictSource}>（{describeConflictSource(item.source)}）</span>
                  </span>
                ))}
              </div>
            </Alert>
          ) : null}

          <div className={s.stackList} role="list" aria-label="内核按栈代理支持矩阵">
            {CORE_STACK_DESCRIPTORS.map((descriptor) => {
              const protocols = coreState.data.stackCapabilities[descriptor.key] ?? [];
              const supported = protocols.length > 0;
              return (
                <div key={descriptor.key} className={s.stackRow} role="listitem">
                  <div className={s.stackCopy}>
                    <span className={s.stackName} title={descriptor.technicalHint}>
                      {descriptor.label}
                    </span>
                    <span className={s.stackScope}>{descriptor.scope}</span>
                  </div>
                  <div className={s.stackProtocols}>
                    {supported ? (
                      <Badge tone="success" variant="soft" size="sm">
                        {formatProtocolList(protocols)}
                      </Badge>
                    ) : (
                      <Badge tone="neutral" variant="outline" size="sm">
                        {descriptor.unsupportedNote ?? "当前环境不可用"}
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className={s.coreProbeBar}>
            <div className={s.toolbarGroup}>
              <SegmentedControl
                size="sm"
                ariaLabel="内核自检目标"
                value={selectedTarget}
                onValueChange={setSelectedTarget}
                options={PROXY_TEST_TARGETS.map((item) => ({
                  value: item.value,
                  label: item.label,
                }))}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={probingCoreTarget !== null}
                disabled={hasCoreConflicts || probingCoreTarget !== null}
                onClick={() => onProbeCore(selectedTarget)}
              >
                内核侧联网自检
              </Button>
            </div>
            <p className={s.mutedNote}>
              {hasCoreConflicts
                ? "存在环境变量冲突时已禁用内核自检。"
                : "仅探测固定白名单首页，不发送搜索词或密钥。"}
            </p>
          </div>

          {coreProbeError ? (
            <p className={s.mutedNote}>{coreProbeError}</p>
          ) : null}

          <NetworkProxyProbeFeedback
            results={probeList}
            sourceLabel="core"
            testId="core-proxy-probe-results"
          />
        </>
      ) : null}
    </div>
  );
}
