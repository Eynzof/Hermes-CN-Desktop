import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, LoadingIndicator, Select } from "@hermes/shared-ui";
import { AcpEditorCard } from "@/components/external-access/acp-editor-card";
import { CliShimCard } from "@/components/external-access/cli-shim-card";
import { LocalApiCard } from "@/components/external-access/local-api-card";
import { McpServerCard } from "@/components/external-access/mcp-server-card";
import s from "@/components/external-access/external-access.module.css";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  buildFallbackExternalAccessStatus,
  fetchExternalAccessStatus,
  getExternalAccessErrorMessage,
  type ExternalAccessLocalApiStatus,
  type ExternalAccessStatus,
} from "@/lib/external-access-bridge";

function countReadyEntries(status: ExternalAccessStatus): number {
  let ready = 0;
  if (status.shim.state === "installed") ready += 1;
  if (status.mcp.commandPath.trim().length > 0 && status.runtimeReady) ready += 1;
  if (status.acp.commandPath.trim().length > 0 && status.runtimeReady) ready += 1;
  if (status.localApi.enabled) ready += 1;
  return ready;
}

export function ExternalAccessSection() {
  const activeProfile = useActiveProfileName();
  const [selectedProfile, setSelectedProfile] = useState<string>(activeProfile || "default");
  const [status, setStatus] = useState<ExternalAccessStatus | null>(null);
  const [nativeAvailable, setNativeAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadStatus = useCallback(async (profile: string): Promise<ExternalAccessStatus | null> => {
    const seq = ++requestSeqRef.current;
    setLoadError(null);
    try {
      const result = await fetchExternalAccessStatus(profile);
      if (seq !== requestSeqRef.current) return null;
      setStatus(result.status);
      setNativeAvailable(result.nativeAvailable);
      return result.status;
    } catch (error) {
      if (seq !== requestSeqRef.current) return null;
      setLoadError(getExternalAccessErrorMessage(error, "无法读取外部工具接入状态"));
      setStatus((prev) => prev ?? buildFallbackExternalAccessStatus(profile));
      return null;
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void loadStatus(selectedProfile);
  }, [loadStatus, selectedProfile]);

  const handleRefresh = useCallback(
    () => loadStatus(selectedProfile),
    [loadStatus, selectedProfile],
  );

  const handleLocalApiUpdated = useCallback((patch: Partial<ExternalAccessLocalApiStatus>) => {
    setStatus((prev) =>
      prev
        ? {
            ...prev,
            localApi: {
              ...prev.localApi,
              ...patch,
            },
          }
        : prev,
    );
  }, []);

  if (loading && !status) {
    return (
      <div className={s.stack} data-testid="external-access-loading">
        <div className={s.loadingRow}>
          <LoadingIndicator size="sm" />
          <span>正在读取接入状态…</span>
        </div>
      </div>
    );
  }

  const view = status ?? buildFallbackExternalAccessStatus(selectedProfile);
  const profileChoices = view.availableProfiles.includes(view.profile)
    ? view.availableProfiles
    : [view.profile, ...view.availableProfiles];
  const readyCount = countReadyEntries(view);

  return (
    <div className={s.stack} data-testid="external-access-section">
      {!nativeAvailable ? (
        <Alert tone="info" size="sm" data-testid="external-access-readonly-banner">
          仅在桌面端本机模式下可安装与写入，以下配置仍可复制。
        </Alert>
      ) : null}

      {loadError ? (
        <Alert
          tone="danger"
          size="sm"
          actions={
            <Button variant="outline" size="xs" onClick={() => void handleRefresh()}>
              重试
            </Button>
          }
          data-testid="external-access-load-error"
        >
          {loadError}
        </Alert>
      ) : null}

      <div className={s.overviewStrip} data-testid="external-access-overview">
        <div className={s.overviewLeft}>
          <span
            className={s.statusDot}
            data-tone={view.runtimeReady ? "success" : "warning"}
            aria-hidden="true"
          />
          <div className={s.overviewTitleRow}>
            <span>{view.runtimeReady ? "内置内核运行中" : "内核未就绪"}</span>
            <span className={s.overviewMeta} data-testid="external-access-overview-meta">
              {view.runtimeVersion ? `v${view.runtimeVersion} · ` : ""}
              {readyCount} / 4 已就绪 · 仅本机
            </span>
          </div>
        </div>

        <div className={s.overviewRight}>
          <label className={s.profileLabel} htmlFor="external-access-profile-select">
            目标档案
          </label>
          <Select
            id="external-access-profile-select"
            className={s.profileSelect}
            controlSize="sm"
            fullWidth={false}
            value={view.profile}
            onChange={(e) => setSelectedProfile(e.target.value)}
          >
            {profileChoices.map((name) => (
              <option key={name} value={name}>
                {name === "default" ? "default（默认）" : name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <CliShimCard
        status={view}
        nativeAvailable={nativeAvailable}
        onRefresh={handleRefresh}
      />

      <McpServerCard status={view} nativeAvailable={nativeAvailable} />

      <AcpEditorCard
        status={view}
        nativeAvailable={nativeAvailable}
        onRefresh={handleRefresh}
      />

      <LocalApiCard
        status={view}
        nativeAvailable={nativeAvailable}
        onLocalApiUpdated={handleLocalApiUpdated}
        onRefresh={handleRefresh}
      />
    </div>
  );
}
