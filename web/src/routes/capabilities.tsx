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
import { CAPABILITY_TARGETS, type Capability } from "@/lib/capability-overview";
import { SectionShell } from "./section-shell";
import s from "./capabilities.module.css";

const STATES = {
  configured: "已配置",
  partial: "部分配置",
  missing: "待配置",
  unknown: "状态未知",
};

// The wire end points match the contacts in the responsive diagram.
const CONTACTS = {
  web: { Icon: ImNetworkIcon, wire: "M240 96H308Q322 96 332 110L405 218Q414 232 430 232H500V300" },
  browser: { Icon: ImDesktopIcon, wire: "M240 300H500" },
  vision: { Icon: DocImageIcon, wire: "M240 504H308Q322 504 332 490L405 382Q414 368 430 368H500V300" },
  memory: { Icon: AiDatabaseIcon, wire: "M760 150H685Q670 150 658 160L592 222Q581 232 565 232H500V300" },
  external: { Icon: AiMemoryExtIcon, wire: "M760 450H685Q670 450 658 440L592 378Q581 368 565 368H500V300" },
};

function CapabilityNode({ node }: { node: Capability }) {
  const { title, destination, to } = CAPABILITY_TARGETS[node.id];
  const { Icon } = CONTACTS[node.id];
  const [page, section] = destination.split(" · ");
  return (
    <Link
      to={to}
      state={{ fromCapabilities: true }}
      className={s.node}
      data-id={node.id}
      data-state={node.state}
      aria-label={`${title}，${STATES[node.state]}，${node.detail}。前往${destination}`}
    >
      <span className={s.contact} aria-hidden="true">
        <Icon size={24} />
        {node.state === "partial" && <Icon size={24} />}
        {node.state === "missing" && (
          <svg viewBox="0 0 24 16" className={s.switch} fill="none" stroke="currentColor" strokeWidth={1.4}>
            <circle cx="4" cy="8" r="2" />
            <circle cx="20" cy="8" r="2" />
            <path d="M6 7L18 1" />
          </svg>
        )}
      </span>
      <span className={s.caption}>
        <strong>{title}</strong>
        <span className={s.detail} title={node.detail}>{node.detail}</span>
        <span className={s.destination}>
          <span><span className={s.pathPrefix}>{page} · </span>{section}</span>
          <CtrlArrowRightIcon size={12} />
        </span>
      </span>
    </Link>
  );
}

export function CapabilitiesRoute() {
  const { profile, model, nodes, loading, refreshing, refresh } = useCapabilityOverview();
  const count = (state: Capability["state"]) => nodes.filter((node) => node.state === state).length;
  const configured = count("configured");
  const partial = count("partial");

  return (
    <SectionShell title="能力总览" sub={`当前档案 · ${profile === "default" ? "默认档案" : profile}`}>
      <div className={s.overview}>
        <div className={s.header}>
          <div className={s.summary} aria-live="polite">
            <span>核心能力</span>
            <strong>{configured} / {nodes.length}</strong> 已配置
            {partial > 0 && <span>部分配置 {partial} 项</span>}
          </div>
          <div
            className={s.progress}
            role="progressbar"
            aria-label="已配置的核心能力"
            aria-valuemin={0}
            aria-valuemax={nodes.length}
            aria-valuenow={configured}
          >
            {nodes.map((node, i) => (
              <span key={node.id} data-state={i < configured ? "configured" : i < configured + partial ? "partial" : undefined} />
            ))}
          </div>
          <Button variant="outline" leadingIcon={<ImRefreshIcon size={16} />} loading={refreshing} onClick={refresh}>
            刷新
          </Button>
        </div>
        <div className={s.board}>
          <div className={s.legend}>
            {Object.entries(STATES).map(([state, label]) => (
              <span key={state}><i data-state={state} />{label}</span>
            ))}
          </div>
          <nav className={s.graph} aria-label="核心能力配置">
            <svg viewBox="0 0 1000 600" preserveAspectRatio="none" className={s.wires} aria-hidden="true">
              {nodes.map(({ id, state }) => (
                <path key={id} d={CONTACTS[id].wire} data-state={state} vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            <div className={s.center}>
              <HermesLogoMark size={40} />
              <span>主模型</span>
              <strong title={model}>{model || (loading ? "读取中…" : "未获取模型")}</strong>
            </div>
            {nodes.map((node) => <CapabilityNode key={node.id} node={node} />)}
          </nav>
          <p className={s.note}>
            {loading ? "正在读取当前档案…" : "点击节点前往设置。进度按当前档案的配置计算，未发起实际调用。"}
          </p>
        </div>
      </div>
    </SectionShell>
  );
}
