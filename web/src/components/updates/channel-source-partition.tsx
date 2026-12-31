import { useCallback, useId, useState } from "react";
import { ChatCopyIcon, ImNetworkIcon, SysLockIcon } from "@hermes/icons";
import type { UpdateConfig, UpdateCredentialStatus } from "@hermes/protocol";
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
  setUpdateConfig,
  validateUpdateConfig,
} from "@/lib/update-config";
import type { SoftwareUpdateState } from "@hermes/protocol";
import s from "./advanced-update-options.module.css";

const CHANNEL_OPTIONS: readonly SegmentedOption<UpdateChannelSegment>[] = [
  { value: "stable", label: "稳定版" },
  { value: "beta", label: "测试版" },
  { value: "prototype", label: "内测版" },
];

type InlineFeedback = { tone: "ok" | "error"; text: string } | null;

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
  cfgDraft: UpdateConfig;
  setCfgDraft: React.Dispatch<React.SetStateAction<UpdateConfig>>;
  manifestDraft: string;
  setManifestDraft: React.Dispatch<React.SetStateAction<string>>;
  timeoutDraft: string;
  setTimeoutDraft: React.Dispatch<React.SetStateAction<string>>;
  credentialStatus: UpdateCredentialStatus | null;
  setCredentialStatus: React.Dispatch<React.SetStateAction<UpdateCredentialStatus | null>>;
  effectiveChannel: string;
  customSourceActive: boolean;
  updateBusy: boolean;
  initialSourceFeedback: InlineFeedback;
  adoptConfigSnapshot: (config: UpdateConfig) => void;
  markConfigLoaded: () => void;
  onRefreshUpdate: () => Promise<SoftwareUpdateState>;
  onCheckUpdate: () => Promise<SoftwareUpdateState>;
}

export function ChannelSourcePartition({
  cfgDraft,
  setCfgDraft,
  manifestDraft,
  setManifestDraft,
  timeoutDraft,
  setTimeoutDraft,
  credentialStatus,
  setCredentialStatus,
  effectiveChannel,
  customSourceActive,
  updateBusy,
  initialSourceFeedback,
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
  const [invitationText, setInvitationText] = useState("");
  const [betaDrawerOpen, setBetaDrawerOpen] = useState(false);
  const [customSourceOpen, setCustomSourceOpen] = useState(false);
  const [inviteFeedback, setInviteFeedback] = useState<InlineFeedback>(null);
  const [sourceFeedback, setSourceFeedback] = useState<InlineFeedback>(null);

  const visibleSourceFeedback = sourceFeedback ?? initialSourceFeedback;
  const segmentChannel = resolveChannelSegmentValue(effectiveChannel);
  const isPreviewChannel = effectiveChannel.trim().toLowerCase() === "canary";
  const showBeta = effectiveChannel !== "stable" || betaDrawerOpen;
  const showCustom = customSourceOpen;

  const rawDeviceId = (cfgDraft.deviceId || credentialStatus?.deviceId || "").trim();
  const maskedDeviceId = maskDeviceId(rawDeviceId);

  const handleChannelChange = useCallback(
    async (nextChannel: UpdateChannelSegment) => {
      setInviteFeedback(null);
      setSourceFeedback(null);
      setBetaDrawerOpen(nextChannel !== "stable");
      const nextConfig: UpdateConfig = { ...cfgDraft, channel: nextChannel };
      setCfgDraft(nextConfig);
      if (!hasUpdateConfigBridge()) return;
      const validationError = validateUpdateConfig(nextConfig);
      if (validationError) {
        setSourceFeedback({ tone: "error", text: validationError });
        return;
      }
      setCfgSaving(true);
      try {
        const saved = await setUpdateConfig(nextConfig);
        adoptConfigSnapshot(saved.config);
        markConfigLoaded();
        if (window.hermesDesktop?.getUpdateCredentialStatus) {
          setCredentialStatus(await getUpdateCredentialStatus());
        }
        await onRefreshUpdate();
      } catch (error) {
        setSourceFeedback({ tone: "error", text: formatOperationError(error, "切换更新渠道") });
      } finally {
        setCfgSaving(false);
      }
    },
    [adoptConfigSnapshot, cfgDraft, markConfigLoaded, onRefreshUpdate, setCfgDraft, setCredentialStatus],
  );

  const handleToggleBetaDrawer = useCallback(() => {
    if (effectiveChannel !== "stable") {
      void handleChannelChange("stable");
      return;
    }
    setBetaDrawerOpen((prev) => !prev);
  }, [effectiveChannel, handleChannelChange]);

  const handleImportInvitation = useCallback(async () => {
    const raw = invitationText.trim();
    if (!raw) {
      setInviteFeedback({ tone: "error", text: "请先粘贴内测邀请配置内容" });
      return;
    }
    setCfgSaving(true);
    setInviteFeedback(null);
    try {
      const saved = await importUpdateInvitation(raw);
      adoptConfigSnapshot(saved.config);
      markConfigLoaded();
      setInvitationText("");
      if (window.hermesDesktop?.getUpdateCredentialStatus) {
        setCredentialStatus(await getUpdateCredentialStatus());
      }
      await onRefreshUpdate();
      setInviteFeedback({ tone: "ok", text: "邀请配置已导入，令牌已安全写入系统凭据库" });
    } catch (error) {
      setInviteFeedback({ tone: "error", text: formatOperationError(error, "导入邀请配置") });
    } finally {
      setCfgSaving(false);
    }
  }, [adoptConfigSnapshot, invitationText, markConfigLoaded, onRefreshUpdate, setCredentialStatus]);

  const handleSaveCustomSource = useCallback(async () => {
    setSourceFeedback(null);
    const candidate: UpdateConfig = {
      ...cfgDraft,
      shellUpdaterEndpoint: cfgDraft.shellUpdaterEndpoint.trim(),
      releaseManifestUrl: toSavedManifestUrl(manifestDraft),
      timeoutSeconds: Number(timeoutDraft),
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
      adoptConfigSnapshot(saved.config);
      markConfigLoaded();
      const checkResult = await onCheckUpdate();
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
  }, [adoptConfigSnapshot, cfgDraft, manifestDraft, markConfigLoaded, onCheckUpdate, timeoutDraft]);

  const handleResetCustomSource = useCallback(async () => {
    setSourceFeedback(null);
    const resetConfig: UpdateConfig = {
      ...cfgDraft,
      shellUpdaterEndpoint: "",
      releaseManifestUrl: DEFAULT_RELEASE_MANIFEST_URL,
      timeoutSeconds: DEFAULT_UPDATE_TIMEOUT_SECONDS,
    };
    adoptConfigSnapshot(resetConfig);
    if (!hasUpdateConfigBridge()) {
      setSourceFeedback({ tone: "ok", text: "已恢复默认主下载站与备用下载站" });
      return;
    }
    setCfgSaving(true);
    try {
      const saved = await setUpdateConfig(resetConfig);
      adoptConfigSnapshot(saved.config);
      markConfigLoaded();
      await onRefreshUpdate();
      setSourceFeedback({ tone: "ok", text: "已恢复默认主下载站与备用下载站" });
    } catch (error) {
      setSourceFeedback({ tone: "error", text: formatOperationError(error, "恢复默认更新源") });
    } finally {
      setCfgSaving(false);
    }
  }, [adoptConfigSnapshot, cfgDraft, markConfigLoaded, onRefreshUpdate]);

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
            options={CHANNEL_OPTIONS}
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
                    disabled={cfgSaving || !invitationText}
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
                    disabled={cfgSaving || !invitationText.trim()}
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
                    value={cfgDraft.shellUpdaterEndpoint}
                    onChange={(event) => {
                      setCfgDraft((prev) => ({ ...prev, shellUpdaterEndpoint: event.target.value }));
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
                {visibleSourceFeedback && (
                  <span
                    className={s.inlineFeedback}
                    data-tone={visibleSourceFeedback.tone === "error" ? "error" : undefined}
                    role={visibleSourceFeedback.tone === "error" ? "alert" : "status"}
                  >
                    {visibleSourceFeedback.text}
                  </span>
                )}
                <div className={s.actionGroup}>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={cfgSaving || updateBusy}
                    onClick={() => void handleResetCustomSource()}
                  >
                    恢复默认源
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={cfgSaving}
                    disabled={cfgSaving || updateBusy}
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
