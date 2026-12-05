import { useCallback, useEffect, useRef, type KeyboardEvent } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Maximize2, Minimize2, PanelRightClose, SquareArrowOutUpRight } from "lucide-react";
import {
  rightPanelActiveTabAtom,
  rightPanelHostsAtom,
  rightPanelMaximizedAtom,
  rightPanelOpenAtom,
  rightPanelTabListAtom,
  type RightPanelTabId,
} from "./shell-state";
import s from "./right-panel.module.css";

const paneId = (tab: RightPanelTabId) => `right-panel-pane-${tab}`;
const tabId = (tab: RightPanelTabId) => `right-panel-tab-${tab}`;

/**
 * 右栏的外框：标签栏（左）+「放大 / 新标签 / 收起」（右）+ 每个已挂标签一个挂载点。
 * 标签内容由页面用 <RightPanel tab="…"> 放进来；切标签只隐藏，不卸载。
 * 放大时右栏盖住聊天列，Esc 或「还原」回来。
 */
export function RightPanelFrame() {
  const tabs = useAtomValue(rightPanelTabListAtom);
  const [active, setActive] = useAtom(rightPanelActiveTabAtom);
  const [maximized, setMaximized] = useAtom(rightPanelMaximizedAtom);
  const setOpen = useSetAtom(rightPanelOpenAtom);
  const setHosts = useSetAtom(rightPanelHostsAtom);
  const tabButtons = useRef(new Map<RightPanelTabId, HTMLButtonElement>());
  const hostRefs = useRef(new Map<RightPanelTabId, (el: HTMLElement | null) => void>());

  // 每个标签一个稳定的 ref 回调，避免每次渲染都先卸再挂挂载点。
  const hostRef = useCallback(
    (tab: RightPanelTabId) => {
      let ref = hostRefs.current.get(tab);
      if (!ref) {
        ref = (el: HTMLElement | null) =>
          setHosts((hosts) => {
            if ((hosts[tab] ?? null) === el) return hosts;
            const next = { ...hosts };
            if (el) next[tab] = el;
            else delete next[tab];
            return next;
          });
        hostRefs.current.set(tab, ref);
      }
      return ref;
    },
    [setHosts],
  );

  useEffect(() => {
    if (!maximized) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // 弹层（Radix 等）先处理 Esc 时会 preventDefault，那一下不算还原。
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setMaximized(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [maximized, setMaximized]);

  const selectTab = (tab: RightPanelTabId) => {
    setActive(tab);
    tabButtons.current.get(tab)?.focus();
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const target =
      event.key === "ArrowRight"
        ? index === last ? 0 : index + 1
        : event.key === "ArrowLeft"
          ? index === 0 ? last : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (target === null) return;
    event.preventDefault();
    selectTab(tabs[target].id);
  };

  const collapse = () => {
    setMaximized(false);
    setOpen(false);
  };

  return (
    <div className={s.frame}>
      <div className={s.bar}>
        <div className={s.tabs} role="tablist" aria-label="右侧面板标签">
          {tabs.map((tab, index) => {
            const selected = tab.id === active;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  if (el) tabButtons.current.set(tab.id, el);
                  else tabButtons.current.delete(tab.id);
                }}
                type="button"
                role="tab"
                id={tabId(tab.id)}
                className={s.tab}
                aria-selected={selected}
                aria-controls={paneId(tab.id)}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActive(tab.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className={s.actions}>
          <button
            type="button"
            className={s.action}
            aria-label={maximized ? "还原右侧面板" : "放大右侧面板"}
            aria-pressed={maximized}
            title={maximized ? "还原（Esc）" : "放大，盖住聊天栏"}
            onClick={() => setMaximized(!maximized)}
          >
            {maximized ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className={s.action}
            aria-label="在新标签页打开"
            aria-disabled="true"
            title="在新标签页打开（即将支持）"
            onClick={(event) => event.preventDefault()}
          >
            <SquareArrowOutUpRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={s.action}
            aria-label="收起右侧面板"
            title="收起"
            onClick={collapse}
          >
            <PanelRightClose size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          ref={hostRef(tab.id)}
          id={paneId(tab.id)}
          className={s.pane}
          role="tabpanel"
          aria-labelledby={tabId(tab.id)}
          hidden={tab.id !== active}
        />
      ))}
    </div>
  );
}
