import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import {
  rightPanelActiveTabAtom,
  rightPanelHostsAtom,
  rightPanelOpenAtom,
  rightPanelTabsAtom,
  type RightPanelTabId,
} from "./shell-state";

interface RightPanelProps {
  /** 放进哪个标签页。默认「执行历史」（activity）。 */
  tab?: RightPanelTabId;
  /** 标签名，也用在顶栏的展开/收起按钮上，例如「执行历史」。 */
  label: string;
  children: ReactNode;
}

interface RightPanelTabContextValue {
  tab: RightPanelTabId;
  /** 这个标签当前是否可见。切到别的标签时内容只是隐藏（display:none），可据此暂停计时等。 */
  active: boolean;
}

const RightPanelTabContext = createContext<RightPanelTabContextValue | null>(null);

/**
 * 内容是否挂在壳层右栏的标签页里。壳层已经画了标签名和「放大 / 新标签 / 收起」，
 * 嵌进来的面板据此可以省掉自己的标题和关闭按钮。不在右栏里时返回 null。
 */
export function useRightPanelTab(): RightPanelTabContextValue | null {
  return useContext(RightPanelTabContext);
}

/**
 * 把内容放进壳层右栏的一个标签页。页面在需要时渲染它即可：挂上后右栏才占宽度、
 * 标签栏和顶栏开关才出现；页面卸载时标签自动移除。
 * 面板收起时不渲染内容；切到别的标签时内容保留（只是隐藏），回来不丢状态。
 */
export function RightPanel({ tab = "activity", label, children }: RightPanelProps) {
  const host = useAtomValue(rightPanelHostsAtom)[tab];
  const open = useAtomValue(rightPanelOpenAtom);
  const active = useAtomValue(rightPanelActiveTabAtom) === tab;
  const setTabs = useSetAtom(rightPanelTabsAtom);
  const context = useMemo(() => ({ tab, active }), [tab, active]);

  useEffect(() => {
    setTabs((tabs) => ({ ...tabs, [tab]: { label } }));
    return () =>
      setTabs((tabs) => {
        const next = { ...tabs };
        delete next[tab];
        return next;
      });
  }, [label, setTabs, tab]);

  if (!host || !open) return null;
  return createPortal(
    <RightPanelTabContext.Provider value={context}>{children}</RightPanelTabContext.Provider>,
    host,
  );
}
