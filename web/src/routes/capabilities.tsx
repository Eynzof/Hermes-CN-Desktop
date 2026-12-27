import type { CSSProperties } from "react";
import { Link } from "react-router-dom";
import {
  AiDatabaseIcon,
  AiMemoryExtIcon,
  CtrlArrowRightIcon,
  DocImageIcon,
  ImDesktopIcon,
  ImNetworkIcon,
  ImRefreshIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { useCapabilityOverview } from "@/hooks/use-capability-overview";
import { CAPABILITY_TARGETS, type Capability, type CapabilityState } from "@/lib/capability-overview";
import { SectionShell } from "./section-shell";
import s from "./capabilities.module.css";

const STATES: Record<CapabilityState, string> = {
  configured: "已配置",
  partial: "部分配置",
  missing: "待配置",
  unknown: "状态未知",
};

// Six equal rows, 100 SVG units each. Each wire starts at the center of its
// node's rows and ends at a separate port on the primary model.
const CONTACTS = {
  web:      { Icon: ImNetworkIcon,   side: "left",  row: 1, port: 228 },
  browser:  { Icon: ImDesktopIcon,   side: "left",  row: 3, port: 300 },
  vision:   { Icon: DocImageIcon,    side: "left",  row: 5, port: 372 },
  memory:   { Icon: AiDatabaseIcon,  side: "right", row: 1, port: 252 },
  external: { Icon: AiMemoryExtIcon, side: "right", row: 4, port: 348 },
} as const;

function CapabilityNode({ node }: { node: Capability }) {
  const { title, destination, to } = CAPABILITY_TARGETS[node.id];
  const { Icon, row, port, side } = CONTACTS[node.id];
  const span = side === "left" ? 2 : 3;
  const start = (row - 1 + span / 2) * 100;
  const pins = { "--start": `${start / 6}%`, "--end": `${port / 6}%` } as CSSProperties;

  return (
    <>
      <Link
        to={to}
        state={{ fromCapabilities: true }}
        className={s.node}
        style={{ gridRow: `${row} / span ${span}` }}
        data-id={node.id}
        data-side={side}
        data-state={node.state}
        aria-label={`${title}，${STATES[node.state]}，${node.detail}。前往${destination}`}
      >
        <span className={s.nodeHead}>
          <span className={s.iconWell} aria-hidden="true"><Icon size={16} duotone={false} /></span>
          <strong>{title}</strong>
          <span className={s.nodeStatus} aria-hidden="true">
            <i className={s.glyph} data-state={node.state} />
            <span>{STATES[node.state]}</span>
          </span>
        </span>
        <span className={s.detail} title={node.detail}>{node.detail}</span>
        <span className={s.destination}>
          <span>{destination}</span>
          <CtrlArrowRightIcon size={12} />
        </span>
      </Link>
      <span className={s.trace} data-side={side} data-state={node.state} style={pins} aria-hidden="true">
        <svg viewBox="0 0 100 600" preserveAspectRatio="none">
          <path d={`M0 ${start}H50V${port}H100`} vectorEffect="non-scaling-stroke" />
        </svg>
      </span>
    </>
  );
}

export function CapabilitiesRoute() {
  const { profile, model, nodes, loading, refreshing, refresh } = useCapabilityOverview();
  const count = (state: CapabilityState) => nodes.filter((node) => node.state === state).length;
  const configured = count("configured");
  const partial = count("partial");
  const unknown = count("unknown");

  return (
    <SectionShell title="能力总览" sub={`当前档案 · ${profile === "default" ? "默认档案" : profile}`}>
      <div className={s.overview}>
        <header className={s.header}>
          <div className={s.summary} aria-live="polite">
            <h2>核心能力</h2>
            <span className={s.metric}><strong>{configured}</strong> / {nodes.length}</span>
            已配置
            {partial > 0 && <span>· 部分配置 {partial} 项</span>}
            {!loading && unknown > 0 && <span>· 未知 {unknown} 项</span>}
          </div>
          <div
            className={s.progress}
            role="progressbar"
            aria-label="已配置的核心能力"
            aria-valuemin={0}
            aria-valuemax={nodes.length}
            aria-valuenow={configured}
            aria-valuetext={`共 ${nodes.length} 项，已配置 ${configured} 项，部分配置 ${partial} 项`}
          >
            {nodes.map((node, i) => (
              <span key={node.id} data-state={i < configured ? "configured" : i < configured + partial ? "partial" : undefined} />
            ))}
          </div>
          <Button variant="outline" leadingIcon={<ImRefreshIcon size={16} />} loading={refreshing} onClick={refresh}>
            刷新
          </Button>
        </header>
        <section className={s.board} aria-label="核心能力示意图">
          <div className={s.boardBar}>
            <div className={s.legend}>
              {Object.entries(STATES).map(([state, label]) => (
                <span key={state}><i className={s.glyph} data-state={state} aria-hidden="true" />{label}</span>
              ))}
            </div>
            <span className={s.hint}>点击节点前往设置</span>
          </div>
          <nav className={s.graph} aria-label="核心能力配置">
            <div className={s.zoneHeaders} aria-hidden="true">
              <span>感知与工具</span>
              <span>记忆系统</span>
            </div>
            <div className={s.schematic}>
              <div className={s.center}>
                <span>主模型</span>
                <HermesLogoMark size={80} className={s.logo} />
                <div className={s.modelName}>
                  <strong title={model}>{model || (loading ? "读取中…" : "未获取模型")}</strong>
                </div>
              </div>
              {nodes.map((node) => <CapabilityNode key={node.id} node={node} />)}
            </div>
          </nav>
          <footer className={s.boardFoot}>
            <span>{loading ? "正在读取当前档案配置…" : "进度按当前档案的配置计算，未发起实际调用。"}</span>
            <span className={s.hint}>从设置页顶栏返回能力总览</span>
          </footer>
        </section>
      </div>
    </SectionShell>
  );
}
