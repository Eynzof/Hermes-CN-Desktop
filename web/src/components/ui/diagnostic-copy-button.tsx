import type { ReactNode } from "react";
import { ChatCopyIcon } from "@hermes/icons";
import { CopyButton, type CopyButtonProps } from "./copy-button";

export interface DiagnosticCopyButtonProps
  extends Omit<CopyButtonProps, "children" | "variant" | "size" | "leadingIcon"> {
  label?: ReactNode;
}

export function DiagnosticCopyButton({
  label = "复制诊断信息",
  ...props
}: DiagnosticCopyButtonProps) {
  return (
    <CopyButton
      {...props}
      variant="outline"
      size="md"
      data-diagnostic-copy="true"
    >
      <ChatCopyIcon size={16} aria-hidden="true" />
      {label}
    </CopyButton>
  );
}
