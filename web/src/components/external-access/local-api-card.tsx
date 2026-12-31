import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChatCopyIcon,
  CtrlChevronRightIcon,
  ImRefreshIcon,
  SysFailIcon,
  SysShieldOkIcon,
  SysSuccessIcon,
  UiEyeIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import { Alert, Badge, Button, CopyButton, Input, Switch, type BadgeTone } from "@hermes/shared-ui";
import {
  getExternalAccessApiKey,
  getExternalAccessErrorMessage,
  probeExternalAccessLocalApi,
  saveExternalAccessLocalApi,
  type ExternalAccessLocalApiStatus,
  type ExternalAccessStatus,
} from "@/lib/external-access-bridge";
import { buildLocalApiCurlSnippet } from "@/lib/external-access-snippets";
import s from "./external-access.module.css";

interface LocalApiCardProps {
  status: ExternalAccessStatus;
  nativeAvailable: boolean;
  onLocalApiUpdated: (next: Partial<ExternalAccessLocalApiStatus>) => void;
  onRefresh: () => Promise<ExternalAccessStatus | null>;
}

interface InlineFeedback {
  tone: "success" | "warning" | "danger" | "info";
  text: string;
  meta?: string;
}

function parsePort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) return null;
  return value;
}

export function LocalApiCard({
  status,
  nativeAvailable,
  onLocalApiUpdated,
  onRefresh,
}: LocalApiCardProps) {
  const { localApi } = status;
  const [portInput, setPortInput] = useState(String(localApi.port));
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [needsRestart, setNeedsRestart] = useState(false);
  const [busy, setBusy] = useState<"toggle" | "port" | "key" | "reset" | "probe" | null>(null);
  const [feedback, setFeedback] = useState<InlineFeedback | null>(null);

  const prevPortRef = useRef(localApi.port);
  useEffect(() => {
    if (prevPortRef.current === localApi.port) return;
    prevPortRef.current = localApi.port;
    setPortInput(String(localApi.port));
  }, [localApi.port]);

  useEffect(() => {
    setRevealedKey(null);
    setNeedsRestart(false);
    setFeedback(null);
  }, [status.profile]);

  const parsedPort = parsePort(portInput);
  const portInvalid = parsedPort === null;
  const portDirty = parsedPort !== null && parsedPort !== localApi.port;

  const displayBaseUrl = portDirty
    ? `http://${localApi.host || "127.0.0.1"}:${parsedPort}/v1`
    : localApi.baseUrl;

  const badge: { tone: BadgeTone; label: string } = !localApi.enabled
    ? { tone: "neutral", label: "未启用" }
    : localApi.reachable
      ? { tone: "success", label: "运行中" }
      : { tone: "warning", label: "已启用 · 未连通" };

  const curlSnippet = useMemo(
    () =>
      buildLocalApiCurlSnippet({
        baseUrl: displayBaseUrl,
        profile: status.profile,
        platform: status.platform,
        apiKey: revealedKey,
      }),
    [displayBaseUrl, revealedKey, status.platform, status.profile],
  );

  const commitSave = async (
    next: { enabled: boolean; port: number; regenerateKey?: boolean },
    kind: "toggle" | "port" | "reset",
  ) => {
    setFeedback(null);
    setBusy(kind);
    try {
      const result = await saveExternalAccessLocalApi({
        profile: status.profile,
        enabled: next.enabled,
        port: next.port,
        regenerateKey: next.regenerateKey,
      });
      if (!result.ok) {
        setFeedback({
          tone: "danger",
          text: result.error || "保存本地接口配置失败",
        });
        return;
      }
      onLocalApiUpdated({
        enabled: result.enabled,
        host: result.host,
        port: result.port,
        baseUrl: result.baseUrl,
        hasKey: result.hasKey,
        keyMasked: result.keyMasked,
      });
      if (next.regenerateKey) {
        setRevealedKey(null);
        setFeedback({
          tone: "info",
          text: result.keyMasked ? `已重置密钥（${result.keyMasked}）` : "已重置密钥",
        });
      } else if (kind === "port") {
        setFeedback({
          tone: "success",
          text: `端口已保存为 ${result.port}`,
        });
      }
      setNeedsRestart(result.needsGatewayRestart);
      await onRefresh();
    } catch (error) {
      setFeedback({
        tone: "danger",
        text: getExternalAccessErrorMessage(error, "保存本地接口配置失败"),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleToggle = (checked: boolean) => {
    const port = parsedPort ?? localApi.port;
    void commitSave({ enabled: checked, port }, "toggle");
  };

  const handleSavePort = () => {
    if (parsedPort === null) {
      setFeedback({ tone: "danger", text: "端口需在 1024–65535 之间" });
      return;
    }
    void commitSave({ enabled: localApi.enabled, port: parsedPort }, "port");
  };

  const handleToggleKey = async () => {
    if (revealedKey !== null) {
      setRevealedKey(null);
      return;
    }
    setBusy("key");
    setFeedback(null);
    try {
      const res = await getExternalAccessApiKey(status.profile);
      if (!res.hasKey || !res.apiKey) {
        setFeedback({ tone: "warning", text: "当前档案尚未生成访问密钥" });
        return;
      }
      setRevealedKey(res.apiKey);
    } catch (error) {
      setFeedback({
        tone: "danger",
        text: getExternalAccessErrorMessage(error, "读取访问密钥失败"),
      });
    } finally {
      setBusy(null);
    }
  };

  const resolveKeyForCopy = async (): Promise<string> => {
    if (revealedKey) return revealedKey;
    const res = await getExternalAccessApiKey(status.profile);
    if (!res.hasKey || !res.apiKey) {
      throw new Error("当前档案尚未生成访问密钥");
    }
    return res.apiKey;
  };

  const handleProbe = async () => {
    setFeedback(null);
    setBusy("probe");
    try {
      const res = await probeExternalAccessLocalApi(status.profile);
      if (res.ok) {
        onLocalApiUpdated({ reachable: true });
        setFeedback({
          tone: "success",
          text: `连通正常${res.statusCode ? ` · HTTP ${res.statusCode}` : ""}${
            res.detail ? ` · ${res.detail}` : ""
          }`,
          meta: typeof res.latencyMs === "number" ? `${res.latencyMs} ms` : undefined,
        });
      } else {
        onLocalApiUpdated({ reachable: false });
        setFeedback({
          tone: "danger",
          text: res.error || res.detail || "接口未连通",
          meta: res.statusCode ? `HTTP ${res.statusCode}` : undefined,
        });
      }
    } catch (error) {
      setFeedback({
        tone: "danger",
        text: getExternalAccessErrorMessage(error, "连通测试失败"),
      });
    } finally {
      setBusy(null);
    }
  };

  const keyDisplay = revealedKey ?? (localApi.hasKey ? (localApi.keyMasked || "已配置") : "未生成");

  return (
    <section className={s.card} data-testid="external-access-openai-card">
      <div className={s.cardHeader}>
        <div className={s.cardTitleRow}>
          <h2 className={s.cardTitle}>本地 OpenAI 接口</h2>
          <Badge size="sm" tone={badge.tone} data-testid="openai-status-badge">
            {badge.label}
          </Badge>
        </div>

        <div className={s.switchWrap}>
          <span className={s.switchLabel}>{localApi.enabled ? "已启用" : "未启用"}</span>
          <Switch
            aria-label="启用本地 OpenAI 接口"
            checked={localApi.enabled}
            disabled={!nativeAvailable || busy !== null}
            onCheckedChange={handleToggle}
          />
        </div>
      </div>

      <div className={s.cardBody} data-dimmed={!localApi.enabled ? "true" : undefined}>
        <div className={s.loopbackBar}>
          <SysShieldOkIcon size={16} className={s.loopbackIcon} aria-hidden="true" />
          <span>
            仅监听本机 <code>127.0.0.1</code>
          </span>
        </div>

        {needsRestart ? (
          <Alert tone="warning" size="sm" data-testid="openai-restart-alert">
            配置已保存，重启后台网关后生效。
          </Alert>
        ) : null}

        <div className={s.openaiGrid}>
          <div className={s.field}>
            <label className={s.fieldLabel} htmlFor="external-access-port-input">
              监听端口
            </label>
            <div className={s.inputActionRow}>
              <Input
                id="external-access-port-input"
                className={s.portInput}
                controlSize="sm"
                mono
                inputMode="numeric"
                maxLength={5}
                invalid={portInvalid}
                aria-describedby={portInvalid ? "external-access-port-error" : undefined}
                value={portInput}
                disabled={!nativeAvailable || busy !== null}
                onChange={(e) => setPortInput(e.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!nativeAvailable || busy !== null || portInvalid || !portDirty}
                loading={busy === "port"}
                onClick={handleSavePort}
              >
                保存
              </Button>
            </div>
            {portInvalid ? (
              <span
                id="external-access-port-error"
                className={s.fieldErrorText}
                role="alert"
                data-testid="openai-port-error"
              >
                端口需在 1024–65535 之间
              </span>
            ) : null}
          </div>

          <div className={s.field}>
            <span className={s.fieldLabel}>接口地址</span>
            <div className={s.inputActionRow}>
              <div className={s.monoReadonly} data-testid="openai-base-url">
                {displayBaseUrl}
              </div>
              <CopyButton
                text={displayBaseUrl}
                variant="outline"
                size="sm"
                statusIconSize={12}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
              >
                复制
              </CopyButton>
            </div>
          </div>
        </div>

        <div className={s.field}>
          <span className={s.fieldLabel}>
            访问密钥（<code>API_SERVER_KEY</code>）
          </span>
          <div className={s.keyRow}>
            <div className={s.monoReadonly} data-testid="openai-key-display">
              {keyDisplay}
            </div>
            <div className={s.keyActions}>
              <Button
                variant="outline"
                size="sm"
                disabled={!nativeAvailable || busy !== null || !localApi.hasKey}
                loading={busy === "key"}
                leadingIcon={
                  revealedKey ? (
                    <UiEyeOffIcon size={12} aria-hidden="true" />
                  ) : (
                    <UiEyeIcon size={12} aria-hidden="true" />
                  )
                }
                onClick={() => void handleToggleKey()}
              >
                {revealedKey ? "隐藏" : "显示"}
              </Button>
              <CopyButton
                text={resolveKeyForCopy}
                variant="outline"
                size="sm"
                statusIconSize={12}
                disabled={!nativeAvailable || busy !== null || !localApi.hasKey}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
              >
                复制
              </CopyButton>
              <Button
                variant="outline"
                tone="danger"
                size="sm"
                disabled={!nativeAvailable || busy !== null}
                loading={busy === "reset"}
                leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
                onClick={() =>
                  void commitSave(
                    { enabled: localApi.enabled, port: parsedPort ?? localApi.port, regenerateKey: true },
                    "reset",
                  )
                }
              >
                重置
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!nativeAvailable || busy !== null || !localApi.enabled}
                loading={busy === "probe"}
                onClick={() => void handleProbe()}
              >
                连通测试
              </Button>
            </div>
          </div>
        </div>

        {feedback ? (
          <div className={s.feedback} data-tone={feedback.tone} data-testid="openai-feedback">
            {feedback.tone === "danger" ? (
              <SysFailIcon size={16} aria-hidden="true" />
            ) : (
              <SysSuccessIcon size={16} aria-hidden="true" />
            )}
            <span className={s.feedbackText}>{feedback.text}</span>
            {feedback.meta ? <span className={s.feedbackMeta}>{feedback.meta}</span> : null}
          </div>
        ) : null}

        <details className={s.curlDetails} data-testid="openai-curl-details">
          <summary className={s.curlSummary}>
            <span className={s.curlSummaryLeft}>
              <CtrlChevronRightIcon size={12} className={s.curlChevron} aria-hidden="true" />
              <span>curl 示例</span>
            </span>
          </summary>
          <div className={s.curlBody}>
            <div className={s.curlBar}>
              <CopyButton
                text={curlSnippet}
                variant="outline"
                size="xs"
                statusIconSize={12}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
              >
                复制
              </CopyButton>
            </div>
            <pre className={s.codePre} data-testid="openai-curl-code">
              <code>{curlSnippet}</code>
            </pre>
          </div>
        </details>
      </div>
    </section>
  );
}
