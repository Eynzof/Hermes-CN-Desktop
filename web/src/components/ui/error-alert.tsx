import type { ReactNode } from "react";
import { Alert, type AlertLayout, type AlertSize } from "@hermes/shared-ui";
import { DiagnosticCopyButton } from "./diagnostic-copy-button";
import { classifyOperationError, type OperationErrorContext } from "@/lib/error-normalizer";
import s from "./error-alert.module.css";

export interface ErrorAlertProps {
  /** Raw error object or pre-normalized string. */
  error: unknown;
  /** Short Chinese action verb (e.g. `"保存配置"`) or explicit fallback title. */
  action?: string;
  domain?: OperationErrorContext["domain"];
  fallbackTitle?: string;
  size?: AlertSize;
  layout?: AlertLayout;
  actions?: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/**
 * Standard user-safe error banner with optional collapsible technical detail disclosure.
 * Never dumps raw English HTTP/Rust/JSON exceptions in the primary text.
 */
export function ErrorAlert({
  error,
  action,
  domain = "operation",
  fallbackTitle,
  size = "sm",
  layout = "stack",
  actions,
  className,
  "data-testid": testId,
}: ErrorAlertProps) {
  const normalized = classifyOperationError(error, {
    domain,
    action,
    fallbackTitle,
  });
  const showDetail = Boolean(normalized.detail && normalized.detail !== normalized.title);

  return (
    <Alert
      tone="danger"
      size={size}
      layout={layout}
      actions={actions}
      className={className}
      data-testid={testId}
    >
      <div className={s.primary}>
        <span>{normalized.title}</span>
        {normalized.hint ? <span className={s.hint}>{normalized.hint}</span> : null}
      </div>
      {showDetail ? (
        <details className={s.details}>
          <summary className={s.summary}>查看技术详情</summary>
          <div className={s.detailBody}>
            <pre className={s.raw} data-raw="true">
              {normalized.detail}
            </pre>
            <DiagnosticCopyButton text={normalized.detail!} label="复制详情" />
          </div>
        </details>
      ) : null}
    </Alert>
  );
}
