import { useEffect, useMemo, useState } from "react";
import { ChatCopyIcon, SysFailIcon, SysLockIcon, SysSuccessIcon } from "@hermes/icons";
import { Alert, Badge, Button, CopyButton, SegmentedControl } from "@hermes/shared-ui";
import {
  getExternalAccessErrorMessage,
  testExternalAccessMcp,
  type ExternalAccessMcpTestResult,
  type ExternalAccessStatus,
} from "@/lib/external-access-bridge";
import {
  buildMcpSnippet,
  MCP_CLIENT_OPTIONS,
  MCP_CORE_TOOLS,
  type McpClientId,
} from "@/lib/external-access-snippets";
import { CodeSnippetBox } from "./code-snippet-box";
import s from "./external-access.module.css";

interface McpServerCardProps {
  status: ExternalAccessStatus;
  nativeAvailable: boolean;
}

type McpMode = "readonly" | "allow_ask";

const MODE_OPTIONS: readonly { value: McpMode; label: string }[] = [
  { value: "readonly", label: "仅只读（默认）" },
  { value: "allow_ask", label: "允许执行任务" },
];

export function McpServerCard({ status, nativeAvailable }: McpServerCardProps) {
  const [mode, setMode] = useState<McpMode>(() =>
    status.mcp.defaultReadOnly ? "readonly" : "allow_ask",
  );
  const [client, setClient] = useState<McpClientId>("agy");
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<ExternalAccessMcpTestResult | null>(null);

  useEffect(() => {
    setProbe(null);
  }, [status.profile, mode]);

  const allowAsk = mode === "allow_ask";

  const snippet = useMemo(
    () =>
      buildMcpSnippet({
        client,
        commandPath: status.mcp.commandPath,
        profile: status.profile,
        allowAsk,
        platform: status.platform,
        hermesHome: status.hermesHome,
        zedConfigPath: status.acp.zedConfigPath,
        installDir: status.shim.installDir,
      }),
    [
      allowAsk,
      client,
      status.acp.zedConfigPath,
      status.hermesHome,
      status.mcp.commandPath,
      status.platform,
      status.profile,
      status.shim.installDir,
    ],
  );

  const handleHandshakeTest = async () => {
    setProbe(null);
    setTesting(true);
    try {
      const result = await testExternalAccessMcp({
        profile: status.profile,
        allowAsk,
      });
      setProbe(result);
    } catch (error) {
      setProbe({
        ok: false,
        error: getExternalAccessErrorMessage(error, "MCP 握手测试失败"),
      });
    } finally {
      setTesting(false);
    }
  };

  const formatTag = snippet.format === "toml" ? "TOML · stdio" : "JSON · stdio";
  const modeMeta = allowAsk ? `${formatTag} · 允许执行` : `${formatTag} · 仅只读`;

  return (
    <section className={s.card} data-testid="external-access-mcp-card">
      <div className={s.cardHeader}>
        <div className={s.cardTitleRow}>
          <h2 className={s.cardTitle}>MCP Server</h2>
          <Badge
            size="sm"
            tone={allowAsk ? "warning" : "success"}
            data-testid="mcp-mode-badge"
          >
            {allowAsk ? "允许执行任务" : "仅只读"}
          </Badge>
        </div>
      </div>

      <div className={s.cardBody}>
        {status.mcp.usingFallbackBinary ? (
          <Alert tone="info" size="sm">
            未安装 PATH 命令，当前使用内置绝对路径。
          </Alert>
        ) : null}

        <div className={s.permRow}>
          <div className={s.permCopy}>
            <span className={s.permTitle}>调用权限</span>
            <span className={s.permHint}>默认仅只读，执行任务需手动开启</span>
          </div>
          <SegmentedControl
            ariaLabel="MCP 调用权限"
            size="sm"
            value={mode}
            options={MODE_OPTIONS}
            onValueChange={setMode}
          />
        </div>

        <div className={s.toolCapsules} data-testid="mcp-tools-capsules">
          {MCP_CORE_TOOLS.map((tool) => {
            const locked = !tool.readOnly && !allowAsk;
            const state = tool.readOnly ? "readonly" : locked ? "locked" : "unlocked";
            return (
              <span
                key={tool.name}
                className={s.toolCapsule}
                data-tool={tool.name}
                data-state={state}
                title={tool.label}
              >
                {locked ? (
                  <SysLockIcon size={12} className={s.toolLockIcon} aria-hidden="true" />
                ) : null}
                <span className={s.toolName}>{tool.name}</span>
                <span className={s.toolRole}>
                  {tool.readOnly ? "只读" : locked ? "已锁定" : "已开放"}
                </span>
              </span>
            );
          })}
        </div>

        <div className={s.configSection}>
          <div className={s.configToolbar}>
            <SegmentedControl
              ariaLabel="MCP 客户端配置"
              size="sm"
              value={client}
              options={MCP_CLIENT_OPTIONS}
              onValueChange={setClient}
            />
            <div className={s.configActions}>
              <Button
                variant="outline"
                size="sm"
                disabled={!nativeAvailable || testing}
                loading={testing}
                onClick={() => void handleHandshakeTest()}
              >
                握手测试
              </Button>
              <CopyButton
                text={snippet.code}
                variant="outline"
                size="sm"
                statusIconSize={12}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
              >
                复制配置
              </CopyButton>
            </div>
          </div>

          <CodeSnippetBox
            pathLabel={snippet.pathLabel}
            meta={modeMeta}
            code={snippet.code}
            format={snippet.format}
            testId="mcp-code-box"
          />

          {probe ? (
            <div
              className={s.feedback}
              data-tone={probe.ok ? "success" : "danger"}
              data-testid="mcp-probe-feedback"
            >
              {probe.ok ? (
                <SysSuccessIcon size={16} aria-hidden="true" />
              ) : (
                <SysFailIcon size={16} aria-hidden="true" />
              )}
              <span className={s.feedbackText}>
                {probe.ok
                  ? `握手通过${
                      probe.tools?.length ? ` · 返回 ${probe.tools.length} 项工具` : ""
                    }${probe.detail ? ` · ${probe.detail}` : ""}`
                  : probe.error || probe.detail || "MCP 握手测试失败"}
              </span>
              {typeof probe.latencyMs === "number" ? (
                <span className={s.feedbackMeta}>{probe.latencyMs} ms</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
