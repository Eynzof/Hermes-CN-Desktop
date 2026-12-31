import { useState } from "react";
import {
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  ImRefreshIcon,
  NavGuideIcon,
} from "@hermes/icons";
import type { ConfigInspectResult, RuntimeInfo } from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import type { NetworkProxyStatus } from "@/lib/tauri-bridge";
import {
  clearQuarantinedRuntimeVersion,
  probeManualProxyReachable,
  resetConfigYamlWithBackup,
  switchProxyToDirectOffline,
} from "@/lib/pe-rescue-bridge";
import { runtime } from "@/lib/runtime";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./pe-rescue.module.css";

interface PePrimaryCardProps {
  mode: "failure" | "offline";
  configInspect: ConfigInspectResult | null;
  runtimeInfo: RuntimeInfo | null;
  proxyStatus: NetworkProxyStatus | null;
  skipTargeted: boolean;
  onSkipTargeted: () => void;
  onRefreshState: () => Promise<void>;
}

const SAFE_CHECKS = [
  "聊天记录保留",
  "个人记忆保留",
  "已装技能与密钥保留",
  "旧设置自动备份",
] as const;

export function PePrimaryCard({
  mode,
  configInspect,
  runtimeInfo,
  proxyStatus,
  skipTargeted,
  onSkipTargeted,
  onRefreshState,
}: PePrimaryCardProps) {
  const [busyAction, setBusyAction] = useState<"auto" | "retry" | "config" | "rollback" | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [rawOpen, setRawOpen] = useState(false);

  const hasBrokenConfig = !skipTargeted && configInspect !== null && configInspect.configValid === false;
  const hasTargetedRollback =
    !skipTargeted &&
    !hasBrokenConfig &&
    runtimeInfo?.supervisorPaused === true &&
    Boolean(runtimeInfo.lastGood);

  async function startRuntimeAfterFix(fallbackHint: string): Promise<boolean> {
    const start = window.hermesDesktop?.startManagedRuntime;
    if (!start) {
      setNotice({ tone: "warn", text: "当前不在桌面环境中，请重新打开应用后重试。" });
      return false;
    }
    const result = await start();
    runtime.applyRuntimeControlResult(result);
    if (result.ok && result.backendReady) {
      setNotice({ tone: "ok", text: "已恢复正常，正在为你打开工作台…" });
      return true;
    }
    setNotice({ tone: "warn", text: fallbackHint });
    return false;
  }

  async function handleTargetedConfigFix() {
    setBusyAction("config");
    setNotice(null);
    try {
      await resetConfigYamlWithBackup();
      setNotice({ tone: "ok", text: "已备份原来的设置并恢复默认设置，正在为你重新打开 Hermes…" });
      await onRefreshState();
      await startRuntimeAfterFix(
        "默认设置已恢复并备份了旧设置，但暂时还没能自动打开。可以试试第二步让其他 AI 协助排查。",
      );
    } catch (error) {
      setNotice({ tone: "warn", text: formatOperationError(error, "恢复默认设置") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTargetedRollback() {
    setBusyAction("rollback");
    setNotice(null);
    try {
      if (window.hermesDesktop?.rollbackRuntime) {
        const res = await window.hermesDesktop.rollbackRuntime();
        if (!res.ok) {
          setNotice({ tone: "warn", text: "退回上一稳定版本未完成，可以改试其他方式或查看高级工具。" });
          return;
        }
      } else if (window.hermesDesktop?.softwareUpdateRollback) {
        const state = await window.hermesDesktop.softwareUpdateRollback("runtime");
        if (state.phase === "error") {
          setNotice({ tone: "warn", text: "退回上一稳定版本未完成，可以改试其他方式或查看高级工具。" });
          return;
        }
      }
      await onRefreshState();
      await startRuntimeAfterFix("已切换到上一稳定版本，如未自动打开请点「直接重试」。");
    } catch (error) {
      setNotice({ tone: "warn", text: formatOperationError(error, "退回上一稳定版本") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAutoRepair() {
    setBusyAction("auto");
    setNotice(null);
    const stepsApplied: string[] = [];
    try {
      if (configInspect && configInspect.configValid === false) {
        await resetConfigYamlWithBackup();
        stepsApplied.push("已备份并恢复默认设置");
      }
      if (proxyStatus?.config.mode === "manual") {
        const reachable = await probeManualProxyReachable(proxyStatus);
        if (!reachable) {
          await switchProxyToDirectOffline(proxyStatus);
          stepsApplied.push("检测到手动代理不可达，已切回直连");
        }
      }
      const quarantined = runtimeInfo?.badVersions?.[0]?.runtimeVersion;
      if (runtimeInfo?.supervisorPaused && quarantined) {
        await clearQuarantinedRuntimeVersion(quarantined);
        stepsApplied.push("已重置启动保护状态");
      }

      const prefix = stepsApplied.length > 0 ? `${stepsApplied.join("，")}，` : "";
      await startRuntimeAfterFix(
        `${prefix}暂时还没能自动打开，可以试试第二步复制排查说明让其他 AI 帮忙看看。`,
      );
      await onRefreshState();
    } catch (error) {
      setNotice({ tone: "warn", text: formatOperationError(error, "自动修复") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDirectRetry() {
    setBusyAction("retry");
    setNotice(null);
    try {
      await startRuntimeAfterFix("暂时还没能打开，建议尝试「自动修复并重新打开」或让其他 AI 协助排查。");
      await onRefreshState();
    } catch (error) {
      setNotice({ tone: "warn", text: formatOperationError(error, "重新打开", "connection") });
    } finally {
      setBusyAction(null);
    }
  }

  if (hasBrokenConfig && configInspect) {
    return (
      <section className={`${s.card} ${s.cardTargeted}`} aria-label="发现设置文件有误">
        <span className={`${s.cardKicker} ${s.cardKickerWarn}`}>已自动找到原因</span>
        <h2 className={s.cardTitle}>发现设置文件有误，恢复默认设置就能正常打开</h2>
        <p className={s.cardDesc}>
          恢复前会自动帮你留一份旧设置备份，你的聊天记录和记忆都会完整保留。
        </p>

        <div className={s.safeChecks} aria-label="数据保留说明">
          {SAFE_CHECKS.map((item) => (
            <span key={item} className={s.safeCheckItem}>
              <CtrlCheckIcon size={12} className={s.safeCheckIcon} aria-hidden="true" />
              <span>{item}</span>
            </span>
          ))}
        </div>

        {notice && (
          <div
            role="status"
            className={`${s.notice} ${notice.tone === "ok" ? s.noticeOk : s.noticeWarn}`}
          >
            {notice.text}
          </div>
        )}

        <div className={s.cardActions}>
          <Button
            variant="solid"
            tone="accent"
            size="lg"
            loading={busyAction === "config"}
            disabled={busyAction !== null && busyAction !== "config"}
            leadingIcon={<CtrlCheckIcon size={16} aria-hidden="true" />}
            onClick={() => void handleTargetedConfigFix()}
          >
            一键修复并重启
          </Button>
          <Button
            variant="outline"
            size="lg"
            disabled={busyAction !== null}
            onClick={onSkipTargeted}
          >
            改试其他方式
          </Button>
        </div>

        <div className={s.cardDivider} />
        <div className={s.rawToggleRow}>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={rawOpen}
            trailingIcon={
              <CtrlChevronDownIcon
                size={12}
                className={`${s.chevron} ${rawOpen ? s.chevronOpen : ""}`}
                aria-hidden="true"
              />
            }
            onClick={() => setRawOpen((open) => !open)}
          >
            {rawOpen ? "收起原始错误详情" : "查看原始错误详情"}
          </Button>
        </div>

        {rawOpen && (
          <div className={s.rawDetailBox}>
            <div>
              {configInspect.errorMessage ??
                (configInspect.errorLine
                  ? `第 ${configInspect.errorLine} 行存在格式错误`
                  : "设置文件格式解析未通过")}
            </div>
            {configInspect.errorContext.length > 0 && (
              <div>
                {configInspect.errorContext.map((line) => (
                  <div
                    key={line.lineNumber}
                    className={line.isErrorLine ? s.rawErrorLine : undefined}
                  >
                    {`${String(line.lineNumber).padStart(4, " ")} | ${line.text}`}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  if (hasTargetedRollback && runtimeInfo?.lastGood) {
    return (
      <section className={`${s.card} ${s.cardTargeted}`} aria-label="可退回上一稳定版本">
        <span className={`${s.cardKicker} ${s.cardKickerWarn}`}>已自动找到原因</span>
        <h2 className={s.cardTitle}>当前版本连续启动失败，可一键退回上一稳定版本</h2>
        <p className={s.cardDesc}>
          退回上一稳定版本不会影响你的聊天记录、记忆和已有设置。
        </p>

        {notice && (
          <div
            role="status"
            className={`${s.notice} ${notice.tone === "ok" ? s.noticeOk : s.noticeWarn}`}
          >
            {notice.text}
          </div>
        )}

        <div className={s.cardActions}>
          <Button
            variant="solid"
            tone="accent"
            size="lg"
            loading={busyAction === "rollback"}
            disabled={busyAction !== null && busyAction !== "rollback"}
            leadingIcon={<ImRefreshIcon size={16} aria-hidden="true" />}
            onClick={() => void handleTargetedRollback()}
          >
            退回上一稳定版本并打开
          </Button>
          <Button
            variant="outline"
            size="lg"
            disabled={busyAction !== null}
            onClick={onSkipTargeted}
          >
            改试其他方式
          </Button>
        </div>
      </section>
    );
  }

  if (mode === "offline") {
    return (
      <section className={`${s.card} ${s.cardPrimary}`} aria-label="重新打开 Hermes">
        <span className={s.cardKicker}>第一步 · 快速恢复</span>
        <h2 className={s.cardTitle}>重新启动并进入工作台</h2>
        <p className={s.cardDesc}>
          你的聊天记录、记忆和设置都已安全保留，启动后会自动恢复完整界面。
        </p>

        {notice && (
          <div
            role="status"
            className={`${s.notice} ${notice.tone === "ok" ? s.noticeOk : s.noticeWarn}`}
          >
            {notice.text}
          </div>
        )}

        <div className={s.cardActions}>
          <Button
            variant="solid"
            tone="accent"
            size="lg"
            loading={busyAction === "retry"}
            disabled={busyAction !== null && busyAction !== "retry"}
            leadingIcon={<ImRefreshIcon size={16} aria-hidden="true" />}
            onClick={() => void handleDirectRetry()}
          >
            重新打开 Hermes
          </Button>
          <Button
            variant="outline"
            size="lg"
            leadingIcon={<NavGuideIcon size={16} aria-hidden="true" />}
            onClick={() => {
              window.location.hash = "#/guide?replay=1";
            }}
          >
            打开新手引导
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className={`${s.card} ${s.cardPrimary}`} aria-label="自动修复建议">
      <span className={s.cardKicker}>第一步 · 推荐先试</span>
      <h2 className={s.cardTitle}>自动检查常见原因并重新打开</h2>
      <p className={s.cardDesc}>
        会自动检查网络代理、常用设置和运行组件并重试，不影响你的聊天记录和记忆。
      </p>

      {notice && (
        <div
          role="status"
          className={`${s.notice} ${notice.tone === "ok" ? s.noticeOk : s.noticeWarn}`}
        >
          {notice.text}
        </div>
      )}

      <div className={s.cardActions}>
        <Button
          variant="solid"
          tone="accent"
          size="lg"
          loading={busyAction === "auto"}
          disabled={busyAction !== null && busyAction !== "auto"}
          leadingIcon={<ImRefreshIcon size={16} aria-hidden="true" />}
          onClick={() => void handleAutoRepair()}
        >
          自动修复并重新打开
        </Button>
        <Button
          variant="outline"
          size="lg"
          loading={busyAction === "retry"}
          disabled={busyAction !== null && busyAction !== "retry"}
          onClick={() => void handleDirectRetry()}
        >
          直接重试
        </Button>
      </div>
    </section>
  );
}
