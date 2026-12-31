import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CtrlArrowRightIcon, CtrlCheckIcon, CtrlCloseIcon } from "@hermes/icons";
import { isDemoEmbedMode, setDemoTourOpen, useDemoModeSnapshot } from "../flag";
import s from "./demo-tour-chip.module.css";

interface DemoTourStop {
  id: string;
  label: string;
  path: string;
  match: (pathname: string) => boolean;
  hint: string;
  quickLinks?: ReadonlyArray<{ label: string; path: string }>;
}

export const DEMO_TOUR_STOPS: readonly DemoTourStop[] = [
  {
    id: "dev",
    label: "研发与产物",
    path: "/tasks/demo-dev-feature?panel=artifacts",
    match: (p) => p === "/tasks/demo-dev-feature",
    hint: "看 Monoid 工具链、右侧 HTML 交互预览与工作区文件浏览",
    quickLinks: [
      { label: "查看工作区文件", path: "/tasks/demo-dev-feature?panel=files" },
      { label: "打开产物库", path: "/artifacts" },
    ],
  },
  {
    id: "office",
    label: "办公与配图",
    path: "/tasks/demo-visual-cover",
    match: (p) =>
      p === "/tasks/demo-visual-cover" ||
      p === "/tasks/demo-office-copy" ||
      p === "/tasks/demo-office-meeting",
    hint: "体验图片理解诊断、封面配图生成、三版本宣发文案与周报看板",
    quickLinks: [
      { label: "三版本宣发文案", path: "/tasks/demo-office-copy?panel=artifacts" },
      { label: "周一例会周报", path: "/tasks/demo-office-meeting?panel=artifacts" },
    ],
  },
  {
    id: "groups",
    label: "群聊与智能体",
    path: "/groups/demo-room-launch",
    match: (p) => p.startsWith("/groups") || p.startsWith("/agents"),
    hint: "主助手统筹、全栈研发、品牌文案接力核对发版清单；智能体独立于普通对话",
    quickLinks: [{ label: "查看智能体名册", path: "/agents" }],
  },
  {
    id: "kanban",
    label: "看板与定时",
    path: "/kanban",
    match: (p) => p.startsWith("/kanban") || p.startsWith("/cron"),
    hint: "试拖看板卡片流转状态，查看每日早报与周五周报定时任务",
    quickLinks: [{ label: "查看定时任务", path: "/cron" }],
  },
  {
    id: "capabilities",
    label: "能力与记忆",
    path: "/capabilities",
    match: (p) =>
      p.startsWith("/capabilities") ||
      p.startsWith("/memory") ||
      p.startsWith("/soul") ||
      p.startsWith("/mcp") ||
      p.startsWith("/skills") ||
      p.startsWith("/plugins") ||
      p.startsWith("/im") ||
      p.startsWith("/analytics"),
    hint: "全绿 5/5 能力总览、长期记忆、MCP 服务、插件中心、飞书微信接入与用量统计",
    quickLinks: [
      { label: "长期记忆", path: "/memory" },
      { label: "MCP", path: "/mcp" },
      { label: "插件", path: "/plugins" },
      { label: "飞书接入", path: "/im/feishu" },
      { label: "用量分析", path: "/analytics" },
    ],
  },
];

export function DemoTourChip() {
  const snapshot = useDemoModeSnapshot();
  const location = useLocation();
  const navigate = useNavigate();
  const [visited, setVisited] = useState<string[]>(["dev"]);

  const activeIdx = Math.max(
    0,
    DEMO_TOUR_STOPS.findIndex((stop) => stop.match(location.pathname)),
  );
  const currentStop = DEMO_TOUR_STOPS[activeIdx] ?? DEMO_TOUR_STOPS[0]!;

  useEffect(() => {
    const matched = DEMO_TOUR_STOPS.find((stop) => stop.match(location.pathname));
    if (!matched) return;
    setVisited((prev) => (prev.includes(matched.id) ? prev : [...prev, matched.id]));
  }, [location.pathname]);

  if (!snapshot.active || !snapshot.tourOpen || isDemoEmbedMode()) return null;

  const nextStop = DEMO_TOUR_STOPS[(activeIdx + 1) % DEMO_TOUR_STOPS.length]!;

  return (
    <aside
      className={s.dock}
      aria-label="演示模式 5 站导览"
      data-testid="demo-tour-chip"
    >
      <div className={s.row}>
        <div className={s.stops} role="tablist" aria-label="演示场景导览">
          {DEMO_TOUR_STOPS.map((stop, idx) => {
            const isActive = idx === activeIdx;
            const isVisited = visited.includes(stop.id);
            return (
              <button
                key={stop.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={s.stopBtn}
                data-active={isActive ? "true" : undefined}
                data-visited={isVisited ? "true" : undefined}
                data-testid={`demo-tour-stop-${stop.id}`}
                onClick={() => navigate(stop.path)}
              >
                <span className={s.stopIndex} aria-hidden="true">
                  {isVisited && !isActive ? <CtrlCheckIcon size={12} /> : idx + 1}
                </span>
                <span>{stop.label}</span>
              </button>
            );
          })}
        </div>

        <span className={s.divider} aria-hidden="true" />

        <button
          type="button"
          className={s.nextBtn}
          data-testid="demo-tour-next-btn"
          onClick={() => navigate(nextStop.path)}
        >
          <span>下一站</span>
          <CtrlArrowRightIcon size={12} aria-hidden="true" />
        </button>

        <button
          type="button"
          className={s.closeBtn}
          aria-label="收起导览条"
          title="收起导览条（可随时从顶部栏重新打开）"
          data-testid="demo-tour-close-btn"
          onClick={() => setDemoTourOpen(false)}
        >
          <CtrlCloseIcon size={12} aria-hidden="true" />
        </button>
      </div>

      <div className={s.subRow}>
        <span>{currentStop.hint}</span>
        {currentStop.quickLinks?.length ? (
          <div className={s.quickLinks}>
            {currentStop.quickLinks.map((link) => (
              <button
                key={link.path}
                type="button"
                className={s.quickLink}
                onClick={() => navigate(link.path)}
              >
                {link.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
