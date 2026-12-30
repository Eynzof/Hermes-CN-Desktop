import { useEffect, useState } from "react";
import { ChatCopyIcon, SysFailIcon, SysSuccessIcon } from "@hermes/icons";
import { Alert, Badge, Button, CopyButton, type BadgeTone } from "@hermes/shared-ui";
import {
  getExternalAccessErrorMessage,
  installExternalAccessShim,
  uninstallExternalAccessShim,
  type ExternalAccessStatus,
  type ShimCommandName,
} from "@/lib/external-access-bridge";
import { buildCliExampleCommand, buildManualPathCommand } from "@/lib/external-access-snippets";
import s from "./external-access.module.css";

interface CliShimCardProps {
  status: ExternalAccessStatus;
  nativeAvailable: boolean;
  onRefresh: () => Promise<ExternalAccessStatus | null>;
}

interface InlineFeedback {
  tone: "success" | "warning" | "danger" | "info";
  text: string;
  meta?: string;
}

function resolveSuggestedCommandName(name: string | null | undefined): ShimCommandName {
  return name === "hermes-desktop" ? "hermes-desktop" : "hermes";
}

function resolveBadge(status: ExternalAccessStatus): { tone: BadgeTone; label: string } {
  const { state, commandName } = status.shim;
  if (state === "installed") {
    return {
      tone: "success",
      label: commandName === "hermes-desktop" ? "已安装 · hermes-desktop" : "已安装",
    };
  }
  if (state === "conflict") return { tone: "warning", label: "存在同名冲突" };
  if (state === "broken") return { tone: "danger", label: "路径失效" };
  return { tone: "neutral", label: "未安装" };
}

export function CliShimCard({ status, nativeAvailable, onRefresh }: CliShimCardProps) {
  const [addToPath, setAddToPath] = useState(true);
  const [busy, setBusy] = useState<"install" | "uninstall" | "verify" | "path" | null>(null);
  const [feedback, setFeedback] = useState<InlineFeedback | null>(null);

  useEffect(() => {
    setFeedback(null);
  }, [status.profile]);

  const { shim } = status;
  const badge = resolveBadge(status);
  const installed = shim.state === "installed";
  const conflict = shim.state === "conflict";
  const broken = shim.state === "broken";
  const activeCommand = shim.commandName
    ? resolveSuggestedCommandName(shim.commandName)
    : resolveSuggestedCommandName(shim.suggestedCommandName);

  const exampleCmd = buildCliExampleCommand({
    platform: status.platform,
    commandName: shim.commandName,
    shimPath: shim.shimPath,
    inPath: shim.inPath,
    installed,
    profile: status.profile,
    hermesHome: status.hermesHome,
    fallbackCommandPath: status.mcp.commandPath,
  });

  const manualPathCmd = buildManualPathCommand(shim.installDir, status.platform);

  const handleInstall = async (commandName: ShimCommandName, writePath: boolean) => {
    setFeedback(null);
    setBusy(writePath && installed ? "path" : "install");
    try {
      const result = await installExternalAccessShim({
        commandName,
        addToPath: writePath,
      });
      await onRefresh();
      if (!result.ok) {
        setFeedback({
          tone: "danger",
          text: result.error || "安装系统命令失败",
        });
        return;
      }
      const suffix = result.pathUpdated && result.shellProfilePath
        ? `，已写入 ${result.shellProfilePath}`
        : !result.inPath
          ? "，新开终端或写入 PATH 后生效"
          : "";
      setFeedback({
        tone: "success",
        text: `已安装 ${result.commandName ?? commandName}（${result.shimPath}）${suffix}`,
        meta: result.verifyOutput ?? undefined,
      });
    } catch (error) {
      setFeedback({
        tone: "danger",
        text: getExternalAccessErrorMessage(error, "安装系统命令失败"),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleUninstall = async () => {
    setFeedback(null);
    setBusy("uninstall");
    try {
      const result = await uninstallExternalAccessShim({ commandName: activeCommand });
      await onRefresh();
      if (!result.ok) {
        setFeedback({
          tone: "danger",
          text: result.error || "卸载失败",
        });
        return;
      }
      setFeedback({
        tone: "info",
        text: `已移除 ${result.shimPath}`,
      });
    } catch (error) {
      setFeedback({
        tone: "danger",
        text: getExternalAccessErrorMessage(error, "卸载失败"),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleVerify = async () => {
    setFeedback(null);
    setBusy("verify");
    try {
      const latest = await onRefresh();
      const target = latest ?? status;
      if (target.shim.state === "installed" && target.shim.inPath) {
        setFeedback({
          tone: "success",
          text: `校验通过：${target.shim.shimPath}`,
          meta: target.runtimeVersion ? `v${target.runtimeVersion}` : undefined,
        });
      } else if (target.shim.state === "installed") {
        setFeedback({
          tone: "warning",
          text: `命令文件存在，但 ${target.shim.installDir} 尚未加入 PATH`,
        });
      } else if (target.shim.state === "conflict") {
        setFeedback({
          tone: "warning",
          text: `检测到同名冲突：${target.shim.conflictPath ?? "hermes"}`,
        });
      } else {
        setFeedback({
          tone: "danger",
          text: "未检测到有效命令，请重新安装",
        });
      }
    } catch (error) {
      setFeedback({
        tone: "danger",
        text: getExternalAccessErrorMessage(error, "校验失败"),
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={s.card} data-testid="external-access-cli-card">
      <div className={s.cardHeader}>
        <div className={s.cardTitleRow}>
          <h2 className={s.cardTitle}>系统命令（PATH）</h2>
          <Badge size="sm" tone={badge.tone} data-testid="cli-shim-badge">
            {badge.label}
          </Badge>
        </div>

        <div className={s.cardActions}>
          {installed ? (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={!nativeAvailable || busy !== null}
                loading={busy === "verify"}
                onClick={() => void handleVerify()}
              >
                校验
              </Button>
              <Button
                variant="outline"
                tone="danger"
                size="sm"
                disabled={!nativeAvailable || busy !== null}
                loading={busy === "uninstall"}
                onClick={() => void handleUninstall()}
              >
                卸载
              </Button>
            </>
          ) : conflict ? (
            <Button
              variant="solid"
              tone="accent"
              size="sm"
              disabled={!nativeAvailable || busy !== null}
              loading={busy === "install"}
              onClick={() => void handleInstall("hermes-desktop", !shim.inPath && addToPath)}
            >
              改用 hermes-desktop 安装
            </Button>
          ) : broken ? (
            <>
              <Button
                variant="solid"
                tone="accent"
                size="sm"
                disabled={!nativeAvailable || busy !== null}
                loading={busy === "install"}
                onClick={() => void handleInstall(activeCommand, !shim.inPath && addToPath)}
              >
                重新安装
              </Button>
              <Button
                variant="outline"
                tone="danger"
                size="sm"
                disabled={!nativeAvailable || busy !== null}
                loading={busy === "uninstall"}
                onClick={() => void handleUninstall()}
              >
                卸载
              </Button>
            </>
          ) : (
            <Button
              variant="solid"
              tone="accent"
              size="sm"
              disabled={!nativeAvailable || busy !== null}
              loading={busy === "install"}
              onClick={() =>
                void handleInstall(
                  resolveSuggestedCommandName(shim.suggestedCommandName),
                  !shim.inPath && addToPath,
                )
              }
            >
              安装
            </Button>
          )}
        </div>
      </div>

      <div className={s.cardBody}>
        {conflict ? (
          <Alert tone="warning" size="sm" data-testid="cli-conflict-alert">
            已检测到其它 <code>hermes</code>
            {shim.conflictPath ? <>（<code>{shim.conflictPath}</code>）</> : null}
            ，可改用 <code>hermes-desktop</code>，不会覆盖原命令。
          </Alert>
        ) : null}

        {broken ? (
          <Alert tone="danger" size="sm">
            当前包装命令指向已失效，请重新安装。
          </Alert>
        ) : null}

        <div className={s.kvGrid}>
          <div className={s.kvItem}>
            <div className={s.kvLabel}>
              <span>{installed ? "命令路径" : "目标路径"}</span>
            </div>
            <div className={s.kvValRow}>
              <span className={s.kvMono} data-testid="cli-shim-path">
                {shim.shimPath}
              </span>
              <CopyButton
                text={shim.shimPath}
                variant="outline"
                size="xs"
                statusIconSize={12}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
              >
                复制
              </CopyButton>
            </div>
          </div>

          <div className={s.kvItem}>
            <div className={s.kvLabel}>
              <span>PATH 状态</span>
              <Badge size="sm" tone={shim.inPath ? "success" : "warning"}>
                {shim.inPath ? "已在 PATH" : "未在 PATH"}
              </Badge>
            </div>
            <div className={s.kvValRow}>
              <span className={s.kvMeta}>
                {conflict && shim.conflictPath
                  ? `保留 ${shim.conflictPath}`
                  : `${shim.commandName ?? shim.suggestedCommandName} · 档案 ${status.profile}`}
              </span>
            </div>
          </div>
        </div>

        {!shim.inPath ? (
          <>
            <div className={s.pathOptRow}>
              <label className={s.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={addToPath}
                  disabled={!nativeAvailable || busy !== null}
                  onChange={(e) => setAddToPath(e.target.checked)}
                />
                <span>写入 Shell PATH</span>
              </label>
              {installed ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!nativeAvailable || busy !== null || !addToPath}
                  loading={busy === "path"}
                  onClick={() => void handleInstall(activeCommand, true)}
                >
                  写入 PATH
                </Button>
              ) : null}
            </div>

            <div className={s.cmdBar} data-testid="cli-manual-path-bar">
              <div className={s.cmdLeft}>
                <span className={s.cmdTag}>手动 PATH</span>
                <code className={s.cmdCode}>{manualPathCmd}</code>
              </div>
              <CopyButton
                text={manualPathCmd}
                variant="outline"
                size="xs"
                statusIconSize={12}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
              >
                复制
              </CopyButton>
            </div>
          </>
        ) : null}

        <div className={s.cmdBar}>
          <div className={s.cmdLeft}>
            <span className={s.cmdTag}>调用示例</span>
            <code className={s.cmdCode} data-testid="cli-example-cmd">
              {exampleCmd}
            </code>
          </div>
          <CopyButton
            text={exampleCmd}
            variant="outline"
            size="xs"
            statusIconSize={12}
            leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
          >
            复制
          </CopyButton>
        </div>

        {feedback ? (
          <div className={s.feedback} data-tone={feedback.tone} data-testid="cli-feedback">
            {feedback.tone === "danger" ? (
              <SysFailIcon size={16} aria-hidden="true" />
            ) : (
              <SysSuccessIcon size={16} aria-hidden="true" />
            )}
            <span className={s.feedbackText}>{feedback.text}</span>
            {feedback.meta ? <span className={s.feedbackMeta}>{feedback.meta}</span> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
