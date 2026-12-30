import { useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  AiTerminalIcon,
  ChatPlayIcon,
  ImResetIcon,
  NavExternalIcon,
  SysPowerIcon,
} from "@hermes/icons";
import { Button, StatusDot } from "@hermes/shared-ui";
import type { TerminalStartResult } from "@/lib/runtime";
import {
  EmbeddedTerminal,
  type EmbeddedTerminalHandle,
  type TerminalPurpose,
  type TerminalStatus,
} from "@/components/console/embedded-terminal";
import { DiagnosticsTabs } from "@/components/app-shell/advanced-hub-tabs";
import { SectionShell } from "./section-shell";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import s from "./console.module.css";

interface CommandAction {
  label: string;
  command: string;
  desc: string;
}

const QUICK_COMMANDS: CommandAction[] = [
  {
    label: "打开 Hermes",
    command: "hermes",
    desc: "启动 Hermes 命令行，按提示对话、修改配置或接入消息平台。",
  },
  {
    label: "查看消息网关状态",
    command: "hermes gateway status",
    desc: "确认消息网关是否在线，以及正在用哪个档案。",
  },
  {
    label: "检查 Hermes 配置",
    command: "hermes setup",
    desc: "重新运行 Hermes 的配置向导，补齐模型、密钥和本地目录。",
  },
  {
    label: "查看可用命令",
    command: "hermes --help",
    desc: "查看命令帮助，了解当前版本支持哪些操作。",
  },
];

function normalizePath(path?: string | null) {
  if (!path) return "—";
  if (path.length <= 58) return path;
  return `…${path.slice(-55)}`;
}

export function ConsoleRoute() {
  const location = useLocation();
  const terminalRef = useRef<EmbeddedTerminalHandle | null>(null);
  const [status, setStatus] = useState<TerminalStatus>("starting");
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<TerminalStartResult | null>(null);
  const [lastCommand, setLastCommand] = useState<string | null>(null);
  const [externalOpening, setExternalOpening] = useState(false);
  const [externalOpened, setExternalOpened] = useState<string | null>(null);

  const isExternalTerminalAvailable = Boolean(window.hermesDesktop?.terminalOpenExternal);
  const autoPurpose = useMemo<TerminalPurpose>(() => {
    const params = new URLSearchParams(location.search);
    const run = params.get("run") ?? params.get("command") ?? "";
    if (["gateway-setup", "gatewaySetup", "gateway_setup"].includes(run)) return "gatewaySetup";
    if (["gateway-status", "gatewayStatus", "gateway_status"].includes(run)) return "gatewayStatus";
    return "shell";
  }, [location.search]);

  const statusText = useMemo(() => {
    if (status === "ready") return "已连接";
    if (status === "starting") return "正在打开终端…";
    if (status === "closed") return "终端已关闭";
    if (status === "unsupported") return "终端只能在桌面端使用";
    return "终端不可用";
  }, [status]);

  const runCommand = (command: string) => {
    if (status !== "ready") return;
    recordFeatureUsed("pe_console");
    setLastCommand(command);
    terminalRef.current?.runCommand(command);
  };

  const restartTerminal = () => {
    window.location.reload();
  };

  const closeTerminal = () => {
    terminalRef.current?.close();
  };

  const openExternalTerminal = () => {
    if (!window.hermesDesktop?.terminalOpenExternal || externalOpening) return;
    setExternalOpening(true);
    setExternalOpened(null);
    setError(null);
    window.hermesDesktop
      .terminalOpenExternal({ purpose: autoPurpose })
      .then((result) => {
        recordFeatureUsed("pe_console");
        setExternalOpened(`已在 ${result.terminal} 打开：${result.command}`);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setExternalOpening(false));
  };

  return (
    <SectionShell
      title="命令行"
      sub={statusText}
      tabs={<DiagnosticsTabs active="console" />}
    >
      <div className={s.layout}>
        <section className={s.mainColumn}>
          <div className={s.summaryCard}>
            <div>
              <div className={s.eyebrow}>命令行</div>
              <h2>不用离开桌面端，直接用命令操作 Hermes。</h2>
              <p>
                这里用的是桌面端自带的 Hermes。输入的命令会真的执行，适合接入消息平台、排查问题，或按文档做一些高级操作。
              </p>
            </div>
            <div className={s.summaryStats}>
              <div>
                <span>Hermes 命令</span>
                <strong>{session?.managedRuntime ? "已就绪" : "等待内核就绪"}</strong>
              </div>
              <div>
                <span>工作目录</span>
                <strong title={session?.cwd}>{normalizePath(session?.cwd)}</strong>
              </div>
            </div>
          </div>

          <div className={s.terminalCard} data-status={status}>
            <div className={s.terminalHeader}>
              <div className={s.terminalHeaderLeft}>
                <div className={s.terminalTitle}>
                  <AiTerminalIcon size={16} />
                  <span>终端</span>
                </div>
                <div className={s.terminalMeta}>
                  <StatusDot
                    tone={status === "ready" ? "success" : status === "starting" ? "warning" : "danger"}
                  />
                  {statusText}
                </div>
              </div>
              <div className={s.terminalActions}>
                <Button
                  variant="outline"
                  size="sm"
                  leadingIcon={<NavExternalIcon size={12} />}
                  onClick={openExternalTerminal}
                  disabled={!isExternalTerminalAvailable || externalOpening}
                >
                  {externalOpening ? "正在打开…" : "在外部终端打开"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  leadingIcon={<ImResetIcon size={12} />}
                  onClick={restartTerminal}
                >
                  重新打开
                </Button>
                <Button
                  variant="outline"
                  tone="danger"
                  size="sm"
                  leadingIcon={<SysPowerIcon size={12} />}
                  onClick={closeTerminal}
                  disabled={status !== "ready"}
                >
                  关闭终端
                </Button>
              </div>
            </div>
            <EmbeddedTerminal
              ref={terminalRef}
              purpose={autoPurpose}
              className={s.terminalSurface}
              onStatusChange={setStatus}
              onSession={setSession}
              onError={setError}
            />
          </div>

          {error && <div className={s.errorBox}>{error}</div>}
          {externalOpened && <div className={s.infoBox}>{externalOpened}</div>}
        </section>

        <aside className={s.sideColumn}>
          <div className={s.panel}>
            <div className={s.panelTitle}>常用操作</div>
            <div className={s.commandList}>
              {QUICK_COMMANDS.map((item) => (
                <button
                  key={item.command}
                  type="button"
                  className={s.commandCard}
                  onClick={() => runCommand(item.command)}
                  disabled={status !== "ready"}
                  data-active={lastCommand === item.command ? "true" : undefined}
                >
                  <span className={s.commandCardHead}>
                    <ChatPlayIcon size={12} />
                    {item.label}
                  </span>
                  <code>{item.command}</code>
                  <span>{item.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div className={s.panel}>
            <div className={s.panelTitle}>使用提示</div>
            <p className={s.helpText}>
              建议先点“打开 Hermes”，进入命令行后按提示操作，就能对话、修改配置，或接入飞书、微信等消息平台。
            </p>
            <p className={s.helpText}>
              这个终端使用当前档案的 <code>HERMES_HOME</code>，不会影响其他档案。
            </p>
          </div>
        </aside>
      </div>
    </SectionShell>
  );
}
