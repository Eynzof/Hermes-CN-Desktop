import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import { rightPanelHostAtom, rightPanelLabelAtom, rightPanelOpenAtom } from "./shell-state";

interface RightPanelProps {
  /** 面板名称，用在顶栏的展开/收起按钮上，例如「执行历史」。 */
  label: string;
  children: ReactNode;
}

/**
 * 把内容放进壳层右栏。页面在需要时渲染它即可：挂上后右栏才占宽度、顶栏才出现
 * 展开/收起按钮；页面卸载时右栏自动让出。同一时间只支持一个面板。
 */
export function RightPanel({ label, children }: RightPanelProps) {
  const host = useAtomValue(rightPanelHostAtom);
  const open = useAtomValue(rightPanelOpenAtom);
  const setLabel = useSetAtom(rightPanelLabelAtom);

  useEffect(() => {
    setLabel(label);
    return () => setLabel(null);
  }, [label, setLabel]);

  if (!host || !open) return null;
  return createPortal(children, host);
}
