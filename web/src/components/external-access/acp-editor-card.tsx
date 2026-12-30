import { useEffect, useMemo, useState } from "react";
import { ChatCopyIcon, SysFailIcon, SysSuccessIcon } from "@hermes/icons";
import { Badge, Button, CopyButton, SegmentedControl, type BadgeTone } from "@hermes/shared-ui";
import {
  getExternalAccessErrorMessage,
  testExternalAccessAcp,
  writeExternalAccessZedConfig,
  type ExternalAccessAcpTestResult,
  type ExternalAccessStatus,
  type ExternalAccessWriteZedResult,
} from "@/lib/external-access-bridge";
import {
  ACP_EDITOR_OPTIONS,
  buildAcpSnippet,
  type AcpEditorId,
} from "@/lib/external-access-snippets";
import { CodeSnippetBox } from "./code-snippet-box";
import s from "./external-access.module.css";

interface AcpEditorCardProps {
  status: ExternalAccessStatus;
  nativeAvailable: boolean;
  onRefresh: () => Promise<ExternalAccessStatus | null>;
}

export function AcpEditorCard({ status, nativeAvailable, onRefresh }: AcpEditorCardProps) {
  const [editor, setEditor] = useState<AcpEditorId>("zed");
  const [testing, setTesting] = useState(false);
  const [writingZed, setWritingZed] = useState(false);
  const [probe, setProbe] = useState<ExternalAccessAcpTestResult | null>(null);
  const [zedResult, setZedResult] = useState<ExternalAccessWriteZedResult | null>(null);

  useEffect(() => {
    setProbe(null);
    setZedResult(null);
  }, [status.profile]);

  const snippet = useMemo(
    () =>
      buildAcpSnippet({
        editor,
        commandPath: status.acp.commandPath,
        profile: status.profile,
        platform: status.platform,
        zedConfigPath: status.acp.zedConfigPath,
        hermesHome: status.hermesHome,
        installDir: status.shim.installDir,
      }),
    [
      editor,
      status.acp.commandPath,
      status.acp.zedConfigPath,
      status.hermesHome,
      status.platform,
      status.profile,
      status.shim.installDir,
    ],
  );

  const badge: { tone: BadgeTone; label: string } = probe
    ? probe.ok
      ? { tone: "success", label: "已就绪" }
      : { tone: "danger", label: "检测失败" }
    : status.acp.zedConfigured
      ? { tone: "success", label: "Zed 已配置" }
      : { tone: "neutral", label: "待检测" };

  const handleTestAcp = async () => {
    setTesting(true);
    try {
      const result = await testExternalAccessAcp(status.profile);
      setProbe(result);
    } catch (error) {
      setProbe({
        ok: false,
        error: getExternalAccessErrorMessage(error, "ACP 检测失败"),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleWriteZed = async () => {
    setZedResult(null);
    setWritingZed(true);
    try {
      const result = await writeExternalAccessZedConfig(status.profile);
      setZedResult(result);
      if (result.ok) {
        await onRefresh();
      }
    } catch (error) {
      setZedResult({
        ok: false,
        configPath: status.acp.zedConfigPath,
        error: getExternalAccessErrorMessage(error, "写入 Zed 配置失败"),
      });
    } finally {
      setWritingZed(false);
    }
  };

  const zedStatusText = status.acp.zedConfigured
    ? "Zed 已写入"
    : status.acp.zedInstalled
      ? "Zed 未写入"
      : "未检测到 Zed";

  return (
    <section className={s.card} data-testid="external-access-acp-card">
      <div className={s.cardHeader}>
        <div className={s.cardTitleRow}>
          <h2 className={s.cardTitle}>ACP 编辑器</h2>
          <Badge size="sm" tone={badge.tone} data-testid="acp-status-badge">
            {badge.label}
          </Badge>
        </div>

        <div className={s.cardActions}>
          <Button
            variant="outline"
            size="sm"
            disabled={!nativeAvailable || testing}
            loading={testing}
            onClick={() => void handleTestAcp()}
          >
            {probe ? "重新检测" : "检测"}
          </Button>
        </div>
      </div>

      <div className={s.cardBody}>
        <div className={s.probeStrip} data-testid="acp-probe-strip">
          <span className={s.probeItem}>
            <code>hermes acp --check</code>
            <span>
              {probe
                ? probe.ok
                  ? `通过${typeof probe.latencyMs === "number" ? ` · ${probe.latencyMs} ms` : ""}`
                  : probe.error || probe.detail || "失败"
                : "未检测"}
            </span>
          </span>
          <span className={s.probeSep} aria-hidden="true" />
          <span className={s.probeItem}>{zedStatusText}</span>
        </div>

        <div className={s.configSection}>
          <div className={s.configToolbar}>
            <SegmentedControl
              ariaLabel="ACP 编辑器配置"
              size="sm"
              value={editor}
              options={ACP_EDITOR_OPTIONS}
              onValueChange={setEditor}
            />
            <div className={s.configActions}>
              <CopyButton
                text={snippet.code}
                variant="outline"
                size="sm"
                statusIconSize={12}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
              >
                复制配置
              </CopyButton>
              {editor === "zed" ? (
                <Button
                  variant="solid"
                  tone="accent"
                  size="sm"
                  disabled={!nativeAvailable || writingZed}
                  loading={writingZed}
                  onClick={() => void handleWriteZed()}
                >
                  备份并写入配置
                </Button>
              ) : null}
            </div>
          </div>

          <CodeSnippetBox
            pathLabel={snippet.pathLabel}
            meta={editor === "zed" ? "写入前自动备份" : "ACP stdio"}
            code={snippet.code}
            format="json"
            testId="acp-code-box"
          />

          {zedResult ? (
            <div
              className={s.feedback}
              data-tone={zedResult.ok ? "success" : "danger"}
              data-testid="acp-zed-feedback"
            >
              {zedResult.ok ? (
                <SysSuccessIcon size={16} aria-hidden="true" />
              ) : (
                <SysFailIcon size={16} aria-hidden="true" />
              )}
              <span className={s.feedbackText}>
                {zedResult.ok ? (
                  <>
                    已写入 <code>{zedResult.configPath}</code>
                    {zedResult.backupPath ? (
                      <>
                        {" "}· 备份：<code>{zedResult.backupPath}</code>
                      </>
                    ) : null}
                  </>
                ) : (
                  zedResult.error || zedResult.detail || "写入 Zed 配置失败"
                )}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
