import { useEffect, useRef } from "react";
import { ChatCopyIcon, CtrlCloseIcon, DocFolderOpenIcon } from "@hermes/icons";
import { Button, Dialog, LoadingState } from "@hermes/shared-ui";
import { redactDiagnosticText } from "@/lib/community-doctor";
import s from "./doctor-modals.module.css";

interface DiagnosticsPreviewModalProps {
  open: boolean;
  text: string;
  onOpenChange: (open: boolean) => void;
  onCopy: () => void;
}

export function DiagnosticsPreviewModal({
  open,
  text,
  onOpenChange,
  onCopy,
}: DiagnosticsPreviewModalProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.modalContent} data-testid="doctor-diagnostics-modal">
          <Dialog.Header>
            <div className={s.modalTitleWrap}>
              <Dialog.Title className={s.modalTitle}>脱敏诊断摘要</Dialog.Title>
              <Dialog.Description className={s.modalSub}>
                已自动隐藏 API Key、令牌、密码与本机用户名路径，可安全用于社区排查
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="xs" iconOnly aria-label="关闭弹窗">
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </Dialog.Header>

          <Dialog.Body>
            <pre className={s.diagPre} data-testid="doctor-diagnostics-pre">
              {text}
            </pre>
          </Dialog.Body>

          <Dialog.Footer>
            <Dialog.Close asChild>
              <Button variant="outline" size="sm" type="button">
                关闭
              </Button>
            </Dialog.Close>
            <Button
              variant="solid"
              tone="accent"
              size="sm"
              type="button"
              onClick={onCopy}
              leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
            >
              复制全文
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface ConfigPreviewModalProps {
  open: boolean;
  loading: boolean;
  pathLabel: string;
  yaml: string;
  error?: string;
  highlightLine?: number;
  highlightFieldPath?: string;
  canOpenDir: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenDir: () => void;
  onOpenAdvancedConfig: () => void;
}

export function ConfigPreviewModal({
  open,
  loading,
  pathLabel,
  yaml,
  error,
  highlightLine,
  highlightFieldPath,
  canOpenDir,
  onOpenChange,
  onOpenDir,
  onOpenAdvancedConfig,
}: ConfigPreviewModalProps) {
  const targetLineRef = useRef<HTMLDivElement | null>(null);
  const lines = yaml ? yaml.split("\n") : [];

  useEffect(() => {
    if (!open || loading || error || typeof highlightLine !== "number") return;
    if (targetLineRef.current) {
      targetLineRef.current.scrollIntoView?.({ block: "center" });
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      targetLineRef.current?.scrollIntoView?.({ block: "center" });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [error, highlightLine, loading, open, yaml]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.modalContent} data-testid="doctor-config-modal">
          <Dialog.Header>
            <div className={s.modalTitleWrap}>
              <Dialog.Title className={s.modalTitle}>
                {highlightLine ? "原文件定位 · config.yaml" : "查看配置文件 · config.yaml"}
              </Dialog.Title>
              <Dialog.Description className={s.modalSub}>
                {pathLabel}
                {highlightLine ? `（第 ${highlightLine} 行）` : ""}
                {highlightFieldPath ? ` · ${highlightFieldPath}` : ""}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="xs" iconOnly aria-label="关闭弹窗">
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </Dialog.Header>

          <Dialog.Body>
            {loading ? (
              <LoadingState variant="block" label="正在读取配置文件只读预览…" />
            ) : error ? (
              <p className={s.modalNote}>读取只读配置预览失败：{redactDiagnosticText(error)}</p>
            ) : (
              <>
                <div className={s.yamlBox}>
                  <div className={s.yamlHead}>
                    <span className={s.yamlPath}>{pathLabel}</span>
                    <span>只读预览（敏感字段已脱敏）</span>
                  </div>
                  <div className={s.yamlLines} data-testid="doctor-config-yaml-lines">
                    {lines.length > 0 ? (
                      lines.map((lineText, idx) => {
                        const ln = idx + 1;
                        const isTarget = typeof highlightLine === "number" && ln === highlightLine;
                        return (
                          <div
                            key={ln}
                            ref={isTarget ? targetLineRef : undefined}
                            className={s.yamlLine}
                            data-highlight={isTarget ? "err" : undefined}
                          >
                            <span className={s.yamlLn}>{ln}</span>
                            <span className={s.yamlCode}>
                              {lineText || " "}
                              {isTarget && (
                                <span className={s.yamlErrTag}>
                                  ← {highlightFieldPath ? `定位字段 ${highlightFieldPath}` : "异常定位行"}
                                </span>
                              )}
                            </span>
                          </div>
                        );
                      })
                    ) : (
                      <div className={s.yamlLine}>
                        <span className={s.yamlLn}>1</span>
                        <span className={s.yamlCode}>（配置文件为空）</span>
                      </div>
                    )}
                  </div>
                </div>
                <p className={s.modalNote}>
                  说明：为确保安全，此处仅提供只读预览，不会自动改写 YAML 原文件。请前往对应设置页保存修改，或打开所在目录手动编辑。
                </p>
              </>
            )}
          </Dialog.Body>

          <Dialog.Footer>
            {canOpenDir && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={onOpenDir}
                leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />}
              >
                打开配置文件目录
              </Button>
            )}
            <Button
              variant="solid"
              tone="accent"
              size="sm"
              type="button"
              onClick={onOpenAdvancedConfig}
            >
              前往高级参数
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
