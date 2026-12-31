import { useCallback, useId, useMemo, useRef, useState } from "react";
import { ChatCopyIcon, ImNetworkIcon, SysLockIcon } from "@hermes/icons";
import type { SoftwareUpdateState, UpdateConfig, UpdateCredentialStatus } from "@hermes/protocol";
import { Button, CopyButton, SegmentedControl, StatusDot, type SegmentedOption } from "@hermes/shared-ui";
import { CollapsibleChevron } from "@/components/ui/collapsible";
import { formatOperationError } from "@/lib/error-normalizer";
import {
  maskDeviceId,
  resolveChannelSegmentValue,
  type UpdateChannelSegment,
} from "@/lib/software-update";
import {
  DEFAULT_RELEASE_MANIFEST_URL,
  DEFAULT_UPDATE_TIMEOUT_SECONDS,
  getUpdateCredentialStatus,
  hasUpdateConfigBridge,
  importUpdateInvitation,
  isDefaultShellUpdaterEndpoint,
  setUpdateConfig,
  validateUpdateConfig,
} from "@/lib/update-config";
import s from "./advanced-update-options.module.css";

const CHANNEL_OPTIONS: readonly SegmentedOption<UpdateChannelSegment>[] = [
  { value: "stable", label: "稳定版" },
  { value: "beta", label: "测试版" },
  { value: "prototype", label: "内测版" },
];

type InlineFeedback = { tone: "ok" | "error"; text: string } | null;

export function toEndpointDraft(shellUpdaterEndpoint: string, stateCustomSource?: boolean): string {
  if (isDefaultShellUpdaterEndpoint(shellUpdaterEndpoint, stateCustomSource)) return "";
  return shellUpdaterEndpoint.trim();
}

export function toManifestDraft(releaseManifestUrl: string): string {
  const trimmed = releaseManifestUrl.trim();
  if (!trimmed || trimmed === DEFAULT_RELEASE_MANIFEST_URL) return "";
  return trimmed;
}

function toSavedManifestUrl(draft: string): string {
  const trimmed = draft.trim();
  return trimmed || DEFAULT_RELEASE_MANIFEST_URL;
}

export interface ChannelSourcePartitionProps {
  savedConfig: UpdateConfig;
  cfgLoaded: boolean;
  endpointDraft: string;
  setEndpointDraft: React.Dispatch<React.SetStateAction<string>>;
  manifestDraft: string;
  setManifestDraft: React.Dispatch<React.SetStateAction<string>>;
  timeoutDraft: string;
  setTimeoutDraft: React.Dispatch<React.SetStateAction<string>>;
  credentialStatus: UpdateCredentialStatus | null;
  setCredentialStatus: React.Dispatch<React.SetStateAction<UpdateCredentialStatus | null>>;
  effectiveChannel: string;
  customSourceActive: boolean;
  updateBusy: boolean;
  loadFeedback: InlineFeedback;
  adoptConfigSnapshot: (config: UpdateConfig, stateCustomSource?: boolean) => void;
  markConfigLoaded: () => void;
  onRefreshUpdate: () => Promise<SoftwareUpdateState>;
  onCheckUpdate: () => Promise<SoftwareUpdateState>;
}

export function ChannelSourcePartition({
  savedConfig,
  cfgLoaded,
  endpointDraft,
  setEndpointDraft,
  manifestDraft,
  setManifestDraft,
  timeoutDraft,
  setTimeoutDraft,
  credentialStatus,
  setCredentialStatus,
  effectiveChannel,
  customSourceActive,
  updateBusy,
  loadFeedback,
  adoptConfigSnapshot,
  markConfigLoaded,
  onRefreshUpdate,
  onCheckUpdate,
}: ChannelSourcePartitionProps) {
  const headingId = useId();
  const inviteInputId = useId();
  const endpointInputId = useId();
  const manifestInputId = useId();
  const timeoutInputId = useId();

  const [cfgSaving, setCfgSaving] = useState(false);
  const [optimisticChannel, setOptimisticChannel] = useState<UpdateChannelSegment | null>(null);
  const [invitationText, setInvitationText] = useState("");
  const [betaDrawerOpen, setBetaDrawerOpen] = useState(false);
  const [customSourceOpen, setCustomSourceOpen] = useState(false);
  const [channelFeedback, setChannelFeedback] = useState<InlineFeedback>(null);
  const [inviteFeedback, setInviteFeedback] = useState<InlineFeedback>(null);
  const [sourceFeedback, setSourceFeedback] = useState<InlineFeedback>(null);
  const channelSwitchingRef = useRef(false);

  const displayedChannel = optimisticChannel ?? effectiveChannel;
  const segmentChannel = resolveChannelSegmentValue(displayedChannel);
  const isPreviewChannel = displayedChannel.trim().toLowerCase() === "canary";
  const showBeta = betaDrawerOpen;
  const showCustom = customSourceOpen;

  const channelControlDisabled =
    !cfgLoaded || cfgSaving || updateBusy || !hasUpdateConfigBridge();

  const channelOptions = useMemo(
    () => CHANNEL_OPTIONS.map((option) => ({ ...option, disabled: channelControlDisabled })),
    [channelControlDisabled],
  );

  const partitionFeedback = channelFeedback ?? loadFeedback;

  const rawDeviceId = (savedConfig.deviceId || credentialStatus?.deviceId || "").trim();
  const maskedDeviceId = maskDeviceId(rawDeviceId);

  const handleChannelChange = useCallback(
    async (nextChannel: UpdateChannelSegment) => {
      if (channelControlDisabled || channelSwitchingRef.current) return;
      channelSwitchingRef.current = true;
      setChannelFeedback(null);
      setInviteFeedback(null);
      setSourceFeedback(null);

      // Submit strictly from persisted savedConfig so unsaved custom source drafts never leak.
      const nextConfig: UpdateConfig = { ...savedConfig, channel: nextChannel };
      const validationError = validateUpdateConfig(nextConfig);
      if (validationError) {
        channelSwitchingRef.current = false;
        setChannelFeedback({ tone: "error", text: validationError });
        return;
      }

      const prevBetaOpen = betaDrawerOpen;
      setOptimisticChannel(nextChannel);
      if (nextChannel !== "stable") {
        setBetaDrawerOpen(true);
      } else {
        setBetaDrawerOpen(false);
      }
      setCfgSaving(true);
      try {
        const saved = await setUpdateConfig(nextConfig);
        const refreshed = await onRefreshUpdate();
        adoptConfigSnapshot(saved.config, refreshed.customSource);
        markConfigLoaded();
        if (window.hermesDesktop?.getUpdateCredentialStatus) {
          setCredentialStatus(await getUpdateCredentialStatus());
        }
        setOptimisticChannel(null);
      } catch (error) {
        setOptimisticChannel(null);
        setBetaDrawerOpen(prevBetaOpen);
        setChannelFeedback({ tone: "error", text: formatOperationError(error, "切换更新渠道") });
      } finally {
        setCfgSaving(false);
        channelSwitchingRef.current = false;
      }
    },
    [
      adoptConfigSnapshot,
      betaDrawerOpen,
      channelControlDisabled,
      markConfigLoaded,
      onRefreshUpdate,
      savedConfig,
      setCredentialStatus,
    ],
  );

  // Decoupled from persisted channel: toggling the invitation drawer never writes disk.
  const handleToggleBetaDrawer = useCallback(() => {
    setBetaDrawerOpen((prev) => !prev);
  }, []);

  const handleImportInvitation = useCallback(async () => {
    if (cfgSaving || updateBusy) return;
    const raw = invitationText.trim();
    if (!raw) {
      setInviteFeedback({ tone: "error", text: "请先粘贴内测邀请配置内容" });
      return;
    }
    setCfgSaving(true);
    setInviteFeedback(null);
    setChannelFeedback(null);
    try {
      const saved = await importUpdateInvitation(raw);
      const refreshed = await onRefreshUpdate();
      adoptConfigSnapshot(saved.config, refreshed.customSource);
      markConfigLoaded();
      setInvitationText("");
      if (window.hermesDesktop?.getUpdateCredentialStatus) {
        setCredentialStatus(await getUpdateCredentialStatus());
      }
      setInviteFeedback({ tone: "ok", text: "邀请配置已导入，令牌已安全写入系统凭据库" });
    } catch (error) {
      setInviteFeedback({ tone: "error", text: formatOperationError(error, "导入邀请配置") });
    } finally {
      setCfgSaving(false);
    }
  }, [
    adoptConfigSnapshot,
    cfgSaving,
    invitationText,
    markConfigLoaded,
    onRefreshUpdate,
    setCredentialStatus,
    updateBusy,
  ]);

  const handleSaveCustomSource = useCallback(async () => {
    if (!cfgLoaded || cfgSaving || updateBusy) return;
    setSourceFeedback(null);
    const trimmedTimeout = timeoutDraft.trim();
    const parsedTimeout = trimmedTimeout === "" ? Number.NaN : Number(trimmedTimeout);
    const trimmedEndpoint = endpointDraft.trim();
    const resolvedEndpoint = trimmedEndpoint
      ? trimmedEndpoint
      : isDefaultShellUpdaterEndpoint(savedConfig.shellUpdaterEndpoint, customSourceActive)
        ? savedConfig.shellUpdaterEndpoint
        : "";
    const candidate: UpdateConfig = {
      ...savedConfig,
      shellUpdaterEndpoint: resolvedEndpoint,
      releaseManifestUrl: toSavedManifestUrl(manifestDraft),
      timeoutSeconds: parsedTimeout,
    };
    const validationError = validateUpdateConfig(candidate);
    if (validationError) {
      setSourceFeedback({ tone: "error", text: validationError });
      return;
    }
    if (!hasUpdateConfigBridge()) {
      setSourceFeedback({ tone: "error", text: "当前环境不支持保存更新源" });
      return;
    }
    setCfgSaving(true);
    try {
      const saved = await setUpdateConfig(candidate);
      const checkResult = await onCheckUpdate();
      adoptConfigSnapshot(saved.config, checkResult.customSource);
      markConfigLoaded();
      if (checkResult.phase === "error") {
        setSourceFeedback({
          tone: "error",
          text: formatOperationError(checkResult.error, "测试更新源连接"),
        });
      } else {
        setSourceFeedback({ tone: "ok", text: "更新源已保存，连接测试通过" });
      }
    } catch (error) {
      setSourceFeedback({ tone: "error", text: formatOperationError(error, "保存更新源") });
    } finally {
      setCfgSaving(false);
    }
  }, [
    adoptConfigSnapshot,
    cfgLoaded,
    cfgSaving,
    customSourceActive,
    endpointDraft,
    manifestDraft,
    markConfigLoaded,
    onCheckUpdate,
    savedConfig,
    timeoutDraft,
    updateBusy,
  ]);

  const handleResetCustomSource = useCallback(async () => {
    if (!cfgLoaded || cfgSaving || updateBusy) return;
    setSourceFeedback(null);
    const resetConfig: UpdateConfig = {
      ...savedConfig,
      shellUpdaterEndpoint: "",
      releaseManifestUrl: DEFAULT_RELEASE_MANIFEST_URL,
      timeoutSeconds: DEFAULT_UPDATE_TIMEOUT_SECONDS,
    };
    if (!hasUpdateConfigBridge()) {
      adoptConfigSnapshot(resetConfig, false);
      setSourceFeedback({ tone: "ok", text: "已恢复默认主下载站与备用下载站" });
      return;
    }
    setCfgSaving(true);
    try {
      const saved = await setUpdateConfig(resetConfig);
      const refreshed = await onRefreshUpdate();
      adoptConfigSnapshot(saved.config, refreshed.customSource);
      markConfigLoaded();
      setSourceFeedback({ tone: "ok", text: "已恢复默认主下载站与备用下载站" });
    } catch (error) {
      setSourceFeedback({ tone: "error", text: formatOperationError(error, "恢复默认更新源") });
    } finally {
      setCfgSaving(false);
    }
  }, [adoptConfigSnapshot, cfgLoaded, cfgSaving, markConfigLoaded, onRefreshUpdate, savedConfig, updateBusy]);

  return (
    <section className={s.partition} aria-labelledby={headingId}>
      <div className={s.partitionHeader}>
        <div className={s.partitionTitleGroup}>
          <span className={s.partitionIndex} aria-hidden="true">1</span>
          <h3 className={s.partitionTitle} id={headingId}>更新渠道与内测接入</h3>
        </div>
        <div className={s.disclosureBar}>
          <Button
            variant="ghost"
            size="xs"
            active={showBeta}
            aria-expanded={showBeta}
            leadingIcon={<CollapsibleChevron open={showBeta} size={12} />}
            onClick={handleToggleBetaDrawer}
          >
            内测邀请配置
          </Button>
          <Button
            variant="ghost"
            size="xs"
            active={showCustom}
            aria-expanded={showCustom}
            leadingIcon={<CollapsibleChevron open={showCustom} size={12} />}
            onClick={() => setCustomSourceOpen((prev) => !prev)}
          >
            自定义更新源（开发 / 内网镜像）
          </Button>
        </div>
      </div>

      <div className={s.channelTopRow}>
        <div className={s.channelControlCluster}>
          <SegmentedControl
            className={s.channelSegmented}
            value={segmentChannel}
            options={channelOptions}
            onValueChange={(next) => void handleChannelChange(next)}
            ariaLabel="更新渠道"
            size="md"
            surface="bordered"
          />
          {isPreviewChannel && (
            <span className={s.pill} data-tone="info">预览通道</span>
          )}
          <span className={s.channelHint}>
            切换渠道不会自动降级；从测试通道返回稳定版需等待更高正式版本。
          </span>
        </div>
      </div>

      {partitionFeedback && (
        <div
          className={s.partitionFeedback}
          role={partitionFeedback.tone === "error" ? "alert" : "status"}
        >
          {partitionFeedback.text}
        </div>
      )}

      {!showBeta && !showCustom && (
        <div className={s.compactRowBar}>
          <div className={s.deviceIdGroup}>
            <span className={s.fieldInlineLabel}>设备标识</span>
            <code className={s.monoChip}>{maskedDeviceId || "首次检查后自动生成"}</code>
            <CopyButton
              variant="outline"
              size="xs"
              text={rawDeviceId}
              disabled={!rawDeviceId}
              copiedLabel="已复制"
            >
              <ChatCopyIcon size={12} />
              复制
            </CopyButton>
            <span className={s.fieldSub}>
              {rawDeviceId ? "已隐藏中间字符，点击可复制完整标识" : "首次检查更新后由本机自动生成"}
            </span>
          </div>
          <span className={s.pill} data-tone={customSourceActive ? "warning" : "success"}>
            <StatusDot size="sm" tone={customSourceActive ? "warning" : "success"} aria-hidden="true" />
            <span>
              {customSourceActive ? "当前使用自定义镜像" : "默认主下载站（异常自动切备用下载站）"}
            </span>
          </span>
        </div>
      )}

      {(showBeta || showCustom) && (
        <div className={s.subPanelGrid} data-columns={showBeta && showCustom ? "2" : "1"}>
          {showBeta && (
            <div className={s.subBox}>
              <div className={s.subBoxHeader}>
                <span className={s.subBoxTitle}>
                  <SysLockIcon size={12} aria-hidden="true" />
                  <span>内测邀请与凭据</span>
                </span>
                <span
                  className={s.pill}
                  data-tone={credentialStatus?.configured ? "success" : "warning"}
                >
                  <StatusDot
                    size="sm"
                    tone={credentialStatus?.configured ? "success" : "warning"}
                    aria-hidden="true"
                  />
                  <span>{credentialStatus?.configured ? "凭据已存系统凭据库" : "待导入内测邀请"}</span>
                </span>
              </div>

              <div className={s.deviceIdGroup}>
                <span className={s.fieldInlineLabel}>设备标识</span>
                <code className={s.monoChip}>{maskedDeviceId || "待导入邀请生成"}</code>
                <CopyButton
                  variant="outline"
                  size="xs"
                  text={rawDeviceId}
                  disabled={!rawDeviceId}
                  copiedLabel="已复制"
                >
                  <ChatCopyIcon size={12} />
                  复制
                </CopyButton>
                <span className={s.fieldSub}>访问令牌仅存系统凭据库，不写入本地文件</span>
              </div>

              <div className={s.field}>
                <label className={s.fieldLabel} htmlFor={inviteInputId}>
                  <span>粘贴内测邀请配置</span>
                </label>
                <textarea
                  id={inviteInputId}
                  className={s.textareaField}
                  value={invitationText}
                  onChange={(event) => {
                    setInvitationText(event.target.value);
                    if (inviteFeedback) setInviteFeedback(null);
                  }}
                  placeholder="粘贴收到的内测邀请配置内容，导入后令牌自动写入系统凭据库"
                />
              </div>

              <div className={s.inlineActions}>
                {inviteFeedback && (
                  <span
                    className={s.inlineFeedback}
                    data-tone={inviteFeedback.tone === "error" ? "error" : undefined}
                    role={inviteFeedback.tone === "error" ? "alert" : "status"}
                  >
                    {inviteFeedback.text}
                  </span>
                )}
                <div className={s.actionGroup}>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={cfgSaving || updateBusy || !invitationText}
                    onClick={() => {
                      setInvitationText("");
                      setInviteFeedback(null);
                    }}
                  >
                    清空
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={cfgSaving}
                    disabled={cfgSaving || updateBusy || !invitationText.trim()}
                    onClick={() => void handleImportInvitation()}
                  >
                    导入邀请配置
                  </Button>
                </div>
              </div>
            </div>
          )}

          {showCustom && (
            <div className={s.subBox}>
              <div className={s.subBoxHeader}>
                <span className={s.subBoxTitle}>
                  <ImNetworkIcon size={12} aria-hidden="true" />
                  <span>自定义更新源（开发 / 内网镜像）</span>
                </span>
                <span className={s.fieldSub}>仅支持 HTTPS 签名地址</span>
              </div>

              <div className={s.formGrid}>
                <div className={s.field}>
                  <label className={s.fieldLabel} htmlFor={endpointInputId}>
                    <span>桌面更新检查地址</span>
                    <span className={s.fieldSub}>留空则使用默认主下载站</span>
                  </label>
                  <input
                    id={endpointInputId}
                    type="url"
                    className={s.inputField}
                    value={endpointDraft}
                    onChange={(event) => {
                      setEndpointDraft(event.target.value);
                      if (sourceFeedback) setSourceFeedback(null);
                    }}
                    placeholder="留空默认连接官方主下载站与备用下载站"
                  />
                </div>
                <div className={s.formRow2}>
                  <div className={s.field}>
                    <label className={s.fieldLabel} htmlFor={manifestInputId}>
                      <span>备用发布清单地址</span>
                    </label>
                    <input
                      id={manifestInputId}
                      type="url"
                      className={s.inputField}
                      value={manifestDraft}
                      onChange={(event) => {
                        setManifestDraft(event.target.value);
                        if (sourceFeedback) setSourceFeedback(null);
                      }}
                      placeholder="留空则使用官方默认发布清单"
                    />
                  </div>
                  <div className={s.field}>
                    <label className={s.fieldLabel} htmlFor={timeoutInputId}>
                      <span>超时（秒）</span>
                    </label>
                    <input
                      id={timeoutInputId}
                      type="number"
                      min={1}
                      max={300}
                      step={1}
                      className={s.inputField}
                      value={timeoutDraft}
                      onChange={(event) => {
                        setTimeoutDraft(event.target.value);
                        if (sourceFeedback) setSourceFeedback(null);
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className={s.inlineActions}>
                {sourceFeedback && (
                  <span
                    className={s.inlineFeedback}
                    data-tone={sourceFeedback.tone === "error" ? "error" : undefined}
                    role={sourceFeedback.tone === "error" ? "alert" : "status"}
                  >
                    {sourceFeedback.text}
                  </span>
                )}
                <div className={s.actionGroup}>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!cfgLoaded || cfgSaving || updateBusy}
                    onClick={() => void handleResetCustomSource()}
                  >
                    恢复默认源
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={cfgSaving}
                    disabled={!cfgLoaded || cfgSaving || updateBusy}
                    onClick={() => void handleSaveCustomSource()}
                  >
                    保存并测试连接
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
