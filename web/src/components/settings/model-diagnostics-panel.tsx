import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button, CopyButton } from "@hermes/shared-ui";
import {
  DIAGNOSTIC_STAGES, runModelDiagnostics, type DiagnosticResult, type ModelDiagnosticInput,
} from "@/lib/model-diagnostics";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import s from "./model-diagnostics-panel.module.css";

interface Props extends ModelDiagnosticInput {
  disabled?: boolean;
  resolveApiKey?: () => Promise<string>;
  isScopeActive?: (generation: number) => boolean;
}

const STAGE_LABEL = { models: "连通性与模型列表", chat: "对话生成", tools: "工具调用" };
const REASONS: Record<DiagnosticResult["kind"], string> = {
  ok: "通过",
  listUnavailable: "未提供模型列表，跳过此项",
  invalidUrl: "请填写不含凭据、查询参数或片段的 HTTP 或 HTTPS 地址。",
  missingModel: "请先填写模型名称。",
  credential: "无法读取已保存的密钥，请重新输入 API Key。",
  network: "无法连接服务，请检查网络、代理和服务地址。",
  timeout: "请求超时，请检查网络或稍后重试。",
  auth: "鉴权失败，请检查 API Key 和访问权限。",
  policy: "服务商的内容安全或风控策略拦截了请求。",
  quota: "可用额度不足，请检查余额和配额。",
  rateLimit: "请求受到限流，请稍后重试。",
  http: "服务商返回错误，请检查接口地址和服务状态。",
  html: "收到 HTML 网页，可能是登录页。请确认填写的是 API 地址。",
  nonJson: "响应不是 JSON，请检查 API 地址和代理。",
  notList: "响应不是模型列表，请检查接口格式和地址。",
  empty: "响应为空，请检查模型和中转服务。",
  reasoningOnly: "诊断请求的输出上限较低，本次只收到思考内容，没有正文。",
  protocol: "响应与所选协议不符，请核对接口格式、地址和模型名。",
  toolsUnsupported: "服务拒绝了工具调用格式，请检查模型和中转是否支持。",
  toolChoice: "服务拒绝指定工具调用方式，尚未验证自动调用能力。",
  toolsIgnored: "模型仅返回正文，未发起工具调用。",
  toolText: "工具调用以普通文本返回，无法作为结构化调用使用。",
  toolInvalid: "工具名、调用编号或参数不符合要求。",
};

function ResultRow({ result }: { result: DiagnosticResult }) {
  const { kind, requestId, status } = result;
  const failed = kind !== "ok" && kind !== "listUnavailable";
  const reason = kind === "invalidUrl" && !window.hermesDesktop?.externalRequest
    ? "请使用不含凭据、查询参数或片段的 HTTPS 地址。浏览器仅可通过 HTTP 诊断本机服务。"
    : REASONS[kind];
  return (
    <div className={s.result} data-outcome={failed ? "failed" : kind}>
      <span role={failed ? "alert" : undefined}>
        {status && status >= 300 ? `HTTP ${status} · ` : ""}{reason}
      </span>
      {requestId && (
        <div className={s.request}>
          <code>{requestId}</code>
          <CopyButton size="xs" variant="outline" text={requestId}>复制请求编号</CopyButton>
        </div>
      )}
    </div>
  );
}

export function ModelDiagnosticsPanel({
  disabled, resolveApiKey, isScopeActive = isCurrentProfileGeneration, ...input
}: Props) {
  const hint = useId();
  const active = useRef<AbortController | null>(null);
  const [rows, setRows] = useState<DiagnosticResult[]>([]);
  const [running, setRunning] = useState(false);
  const { providerId, model, baseUrl, apiMode, apiKey, supportsModelListing } = input;

  // A controller identifies exactly one run, even across A → B → A. Do not put keys into React keys or caches.
  useLayoutEffect(() => {
    setRows([]);
    setRunning(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [providerId, model, baseUrl, apiMode, apiKey, supportsModelListing, disabled]);

  async function toggle() {
    if (active.current) {
      active.current.abort();
      active.current = null;
      setRunning(false);
      return;
    }
    setRows([]);
    const controller = new AbortController();
    active.current = controller;
    const generation = getProfileSwitchGeneration();
    const isCurrent = () => active.current === controller && isScopeActive(generation);
    setRunning(true);
    try {
      const key = apiKey.trim() || await resolveApiKey?.() || "";
      if (!isCurrent()) return;
      await runModelDiagnostics({ ...input, apiKey: key }, {
        signal: controller.signal, isCurrent, onResult: row => setRows(prev => [...prev, row]),
      });
    } catch {
      if (isCurrent()) setRows([{ stage: "models", kind: "credential" }]);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setRunning(false);
      }
    }
  }

  return (
    <section className={s.panel} aria-label="模型诊断">
      <div className={s.heading}>
        <strong>模型诊断</strong>
        <Button type="button" variant="outline" size="sm" aria-describedby={hint}
          disabled={disabled || !baseUrl.trim() || !model.trim()} onClick={() => void toggle()}>
          {running ? "停止诊断" : "开始诊断"}
        </Button>
      </div>
      <p id={hint} className={s.hint}>
        检查模型列表、对话和工具调用。将发送 2–3 次极小请求，可能产生微量费用。
      </p>
      {(running || rows.length > 0) && (
        <ol className={s.stages} aria-live="polite">
          {DIAGNOSTIC_STAGES.map((stage, index) => (
            <li key={stage}>
              <strong>{STAGE_LABEL[stage]}</strong>
              {rows[index] ? <ResultRow result={rows[index]} /> : (
                <span>{!running ? "未执行" : index === rows.length ? "检查中…" : "等待中"}</span>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
