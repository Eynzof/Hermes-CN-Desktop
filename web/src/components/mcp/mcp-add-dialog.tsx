import { useState } from "react";
import { NavExternalIcon } from "@hermes/icons";
import { Alert, Button, Field, Input, Select, Textarea } from "@hermes/shared-ui";
import { isPublicHttpsUrl, type McpServerCreate } from "@hermes/protocol";
import { useAddMcpServer } from "@/hooks/use-mcp";
import { openExternalUrl } from "@/lib/external-links";
import { McpDialogShell } from "./mcp-dialog-shell";
import { errText, parseArgs, parseEnv } from "./parse";
import s from "./mcp.module.css";

type Transport = "http" | "stdio";

export interface McpAddDialogInitialValues {
  name?: string;
  transport?: Transport;
  url?: string;
  authHint?: string;
  headerName?: string;
  envKeyHint?: string;
  docsUrl?: string;
}

export function McpAddDialog({
  existingNames,
  initialValues,
  onClose,
  onSaved,
}: {
  existingNames: string[];
  initialValues?: McpAddDialogInitialValues;
  onClose: () => void;
  onSaved: () => void;
}) {
  const add = useAddMcpServer();
  const [name, setName] = useState(initialValues?.name ?? "");
  const [transport, setTransport] = useState<Transport>(initialValues?.transport ?? "http");
  const [auth, setAuth] = useState("");
  const [url, setUrl] = useState(initialValues?.url ?? "");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [error, setError] = useState<string | null>(null);
  const prefillDocsUrl =
    initialValues?.docsUrl && isPublicHttpsUrl(initialValues.docsUrl)
      ? initialValues.docsUrl
      : undefined;
  const hasPrefillHint = Boolean(
    initialValues?.authHint || initialValues?.headerName || initialValues?.envKeyHint || prefillDocsUrl,
  );

  const submit = () => {
    setError(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setError("请填写服务名称");
      return;
    }
    if (existingNames.includes(trimmed)) {
      setError("已经有同名的服务了");
      return;
    }
    if (transport === "http" && !url.trim()) {
      setError("HTTP/SSE 服务需要填写 URL");
      return;
    }
    if (transport === "stdio" && !command.trim()) {
      setError("stdio 服务需要填写命令");
      return;
    }

    const body: McpServerCreate = { name: trimmed };
    if (transport === "http") {
      body.url = url.trim();
      if (auth) body.auth = auth;
    } else {
      body.command = command.trim();
      try {
        const argList = parseArgs(args);
        if (argList.length) body.args = argList;
      } catch (error) { setError(errText(error)); return; }
      const envMap = parseEnv(env);
      if (Object.keys(envMap).length) body.env = envMap;
    }

    add.mutate(body, {
      onSuccess: () => {
        onSaved();
        onClose();
      },
      onError: (err) => setError(errText(err)),
    });
  };

  return (
    <McpDialogShell
      open
      title="添加 MCP 服务"
      busy={add.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={add.isPending}>
            取消
          </Button>
          <Button
            variant="solid"
            tone="accent"
            onClick={submit}
            loading={add.isPending}
            disabled={name.trim().length === 0}
          >
            添加
          </Button>
        </>
      }
    >
      <Field label="名称" required hint="可用字母、数字、- 和 _，会出现在这个服务的工具名里。">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如 filesystem"
          mono
          autoFocus
          disabled={add.isPending}
        />
      </Field>

      {hasPrefillHint ? (
        <Alert
          tone="info"
          size="sm"
          actions={
            prefillDocsUrl ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                trailingIcon={<NavExternalIcon size={12} />}
                onClick={() => void openExternalUrl(prefillDocsUrl)}
              >
                查看接入文档
              </Button>
            ) : undefined
          }
        >
          已预填推荐远程服务的名称与地址，请核对后再点击「添加」。
          {initialValues?.authHint ? ` 认证说明：${initialValues.authHint}` : ""}
          {initialValues?.headerName ? ` 请求头：${initialValues.headerName}。` : ""}
          {initialValues?.envKeyHint ? ` 环境变量提示：${initialValues.envKeyHint}。` : ""}
        </Alert>
      ) : null}

      <Field label="传输方式">
        <Select
          aria-label="传输方式"
          value={transport}
          onChange={(e) => setTransport(e.target.value as Transport)}
          disabled={add.isPending}
        >
          <option value="http">HTTP / SSE（远程服务）</option>
          <option value="stdio">stdio（本地命令）</option>
        </Select>
      </Field>

      {transport === "http" ? (
        <>
        <Field label="认证方式">
          <Select aria-label="认证方式" value={auth} onChange={(event) => setAuth(event.target.value)} disabled={add.isPending}>
            <option value="">无认证</option>
            <option value="oauth">OAuth 浏览器授权</option>
          </Select>
        </Field>
        <Field label="URL" required>
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/mcp"
            mono
            disabled={add.isPending}
          />
        </Field>
        </>
      ) : (
        <>
          <Field label="命令" required>
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="npx"
              mono
              disabled={add.isPending}
            />
          </Field>
          <Field label="参数（可选）" hint="用空格或逗号分隔；带空格的路径请加引号。">
            <Input
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              placeholder="-y @modelcontextprotocol/server-filesystem /tmp"
              mono
              disabled={add.isPending}
            />
          </Field>
          <Field label="环境变量（可选）" hint="每行一个 KEY=VALUE，比如 API Key。">
            <Textarea
              className={s.envArea}
              value={env}
              onChange={(e) => setEnv(e.target.value)}
              placeholder={"API_KEY=secret\nDEBUG=1"}
              disabled={add.isPending}
            />
          </Field>
        </>
      )}

      {error && <div className={s.formError}>{error}</div>}
    </McpDialogShell>
  );
}
