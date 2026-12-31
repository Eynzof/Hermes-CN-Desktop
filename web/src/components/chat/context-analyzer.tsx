import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  NavExternalIcon,
  UiEyeIcon,
} from "@hermes/icons";
import type { ContextInventoryItem, ContextInventoryResult } from "@hermes/protocol";
import { Button, Select } from "@hermes/shared-ui";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { useConfig } from "@/hooks/use-config";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import {
  useContextInventory,
  useContextItemText,
  useSaveCompressionThreshold,
  type ContextInspector,
} from "@/hooks/use-context-inventory";
import { useContextToggles, type ItemToggle } from "@/hooks/use-context-toggles";
import {
  contextItemRoute,
  contextItemTitle,
  contextLayout,
  formatTokens,
  orderedGroups,
  percentText,
  relativeTime,
  thresholdChoices,
  toolsetLabel,
} from "@/lib/context-inventory";
import s from "./context-analyzer.module.css";

const FIRST_ROWS = 8;

/** 改动从什么时候起算，写在每一类展开后的最上面。 */
const GROUP_NOTES: Record<string, string> = {
  conversation: "压缩会把较早的消息换成一份摘要。",
  system_prompt: "Hermes 每次请求都会带上，不能单独关闭。",
  tools: "开关只对新对话生效，已经开始的对话保持原来的工具。",
  mcp: "停用后马上生效，当前对话也一样；下一条消息要重新计算提示词缓存。Hermes 不会把 MCP 服务器自带的说明放进上下文，所以这里只有工具。",
  skills: "这里只算启动时放进去的一行简介，全文在调用技能时才加载。关闭后新对话不再占用；当前对话下一条消息起不再使用，占用要到下次压缩后才降下来。",
  memory: "修改后新对话生效；当前对话要到下次压缩后才更新。",
};

/** 占用分析：只在弹层打开时挂载，所以关着的时候不取数也不计算。 */
export function ContextAnalyzer({ inspector, busy, fallback }: {
  inspector: ContextInspector;
  busy: boolean;
  /** 取不到明细时显示的简单占用。 */
  fallback: ReactNode;
}) {
  const query = useContextInventory(inspector, true, busy);
  const [viewing, setViewing] = useState<ContextInventoryItem | null>(null);
  // 放在这一层：看完原文返回时，刚才展开的分类还开着。
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const { state } = query;

  if (state?.status !== "ready") {
    const note = query.isError
      ? "没有读取到占用明细，可以关掉再打开试试。"
      : state?.status === "unsupported"
        ? "当前内核还不能分析上下文占用，更新 Hermes 后可以看到。"
        : state?.status === "empty"
          ? "发出第一条消息后就能看到占用明细。"
          : "正在读取占用明细…";
    return <div className={s.simple}>{fallback}<p className={s.note} role="status">{note}</p></div>;
  }
  if (viewing) {
    return <ItemText profile={inspector.profile} sessionId={state.sessionId} item={viewing} onBack={() => setViewing(null)} />;
  }
  return (
    <Overview
      data={state.data}
      detailed={state.detailed}
      inspector={inspector}
      busy={busy}
      openGroup={openGroup}
      setOpenGroup={setOpenGroup}
      onView={setViewing}
      onRefresh={() => void query.refetch()}
    />
  );
}

function Overview({ data, detailed, inspector, busy, openGroup, setOpenGroup, onView, onRefresh }: {
  data: ContextInventoryResult;
  detailed: boolean;
  inspector: ContextInspector;
  busy: boolean;
  openGroup: string | null;
  setOpenGroup: (id: string | null) => void;
  onView: (item: ContextInventoryItem) => void;
  onRefresh: () => void;
}) {
  const layout = contextLayout(data);
  const groups = orderedGroups(data);
  const sum = groups.reduce((total, group) => total + group.tokens, 0);
  const share = (tokens: number) => `${layout.max > 0 ? Math.min(100, (tokens / layout.max) * 100) : 0}%`;
  const activeProfile = useActiveProfileName();
  const profileDisplay = useProfileDisplayResolver();
  const toggles = useContextToggles(inspector, detailed);
  const isCrossProfile = Boolean(inspector.profile && inspector.profile !== activeProfile);
  const crossProfileLabel = isCrossProfile && inspector.profile
    ? profileDisplay.resolve(inspector.profile).label
    : "";
  const toggleGroup = (id: string) => setOpenGroup(openGroup === id ? null : id);
  const itemProps = { inspector, activeProfile, onView, toggleFor: toggles.toggleFor };

  return (
    <div className={s.root}>
      <header className={s.head}>
        <strong>上下文窗口</strong>
        {data.model ? <span className={s.model}>{data.model}</span> : null}
      </header>
      <div className={s.total}>
        <span>已用 {percentText(layout.used, layout.max) || "0%"}</span>
        <span className={s.number}>
          {data.context_estimated ? "约 " : ""}{formatTokens(layout.used)} / {formatTokens(layout.max)}
        </span>
      </div>
      <div className={s.meter} aria-hidden="true">
        {groups.map((group) => group.tokens > 0 ? (
          // 各项是估算值，按比例分配已用的部分，保证整条和总数对得上。
          <i key={group.id} data-group={group.id} style={{ width: share(sum > 0 ? (group.tokens / sum) * layout.used : 0) }} />
        ) : null)}
        <i data-group="free" style={{ width: share(layout.free) }} />
        {layout.reserve > 0 ? <i data-group="reserve" style={{ width: share(layout.reserve) }} /> : null}
      </div>

      <ul className={s.groups}>
        {groups.map((group) => {
          const items = [...group.items].sort((a, b) => b.tokens - a.tokens);
          const expandable = items.length > 0;
          const open = openGroup === group.id;
          return (
            <li key={group.id}>
              <GroupRow
                id={group.id}
                label={group.label}
                hint={group.hint}
                count={expandable && group.id !== "conversation" ? items.length : undefined}
                tokens={group.tokens}
                percent={percentText(group.tokens, layout.max)}
                open={expandable ? open : undefined}
                onClick={() => toggleGroup(group.id)}
              />
              <Collapsible open={open && expandable}>
                <div className={s.detail}>
                  <p className={s.note}>{GROUP_NOTES[group.id]}</p>
                  {isCrossProfile && group.id === "mcp" ? (
                    <p className={s.note} data-testid="context-cross-profile-hint">
                      当前对话属于档案「{crossProfileLabel}」，切换右上角档案后可在此开关或管理 MCP。
                    </p>
                  ) : isCrossProfile && group.id === "memory" ? (
                    <p className={s.note} data-testid="context-cross-profile-hint">
                      当前对话属于档案「{crossProfileLabel}」，切换右上角档案后可跳转对应的记忆或人格页面。
                    </p>
                  ) : null}
                  <ItemList items={items} {...itemProps} />
                  {group.id === "tools" ? <ClosedToolsets toggles={toggles} /> : null}
                </div>
              </Collapsible>
            </li>
          );
        })}
        {layout.reserve > 0 ? (
          <li><GroupRow id="reserve" label="压缩预留" tokens={layout.reserve} percent={percentText(layout.reserve, layout.max)} /></li>
        ) : null}
        <li><GroupRow id="free" label="剩余空间" tokens={layout.free} percent={percentText(layout.free, layout.max)} /></li>
        {data.deferred.length > 0 ? (
          <li className={s.deferred}>
            <GroupRow
              id="deferred"
              label="用到才加载（不计入）"
              count={data.deferred.length}
              tokens={data.deferred.reduce((total, item) => total + item.tokens, 0)}
              open={openGroup === "deferred"}
              onClick={() => toggleGroup("deferred")}
            />
            <Collapsible open={openGroup === "deferred"}>
              <div className={s.detail}>
                <p className={s.note}>这些工具只留了名字，用到时才把说明加载进来，所以没有算在已用里。</p>
                {isCrossProfile && data.deferred.some((item) => item.kind === "mcp_server") ? (
                  <p className={s.note} data-testid="context-cross-profile-hint">
                    当前对话属于档案「{crossProfileLabel}」，切换右上角档案后可在此开关或管理 MCP。
                  </p>
                ) : null}
                <ItemList items={[...data.deferred].sort((a, b) => b.tokens - a.tokens)} {...itemProps} />
              </div>
            </Collapsible>
          </li>
        ) : null}
      </ul>
      {toggles.error ? <p className={s.error} role="alert">没有保存成功：{toggles.error}</p> : null}
      <p className={s.note}>
        {detailed
          ? "分项按字数估算，和模型返回的总数会有一点出入。"
          : "当前内核只提供分类合计，更新 Hermes 后可以看到每一项。"}
      </p>
      <Compaction data={data} inspector={inspector} busy={busy} onDone={onRefresh} />
    </div>
  );
}

function GroupRow({ id, label, hint, count, tokens, percent, open, onClick }: {
  id: string;
  label: string;
  hint?: string;
  count?: number;
  tokens: number;
  percent?: string;
  /** undefined 表示没有明细，不能展开。 */
  open?: boolean;
  onClick?: () => void;
}) {
  const body = (
    <>
      <i className={s.swatch} data-group={id} aria-hidden="true" />
      <span className={s.groupLabel}>{label}{count ? <small>{count} 项</small> : null}{hint ? <small>{hint}</small> : null}</span>
      <span className={s.number}>{formatTokens(tokens)}</span>
      <span className={s.percent}>{percent}</span>
      {open === undefined ? <span className={s.chevron} /> : (
        <span className={s.chevron} aria-hidden="true"><CollapsibleChevron open={open} size={12} /></span>
      )}
    </>
  );
  return open === undefined
    ? <div className={s.groupRow}>{body}</div>
    : <button type="button" className={s.groupRow} aria-expanded={open} onClick={onClick}>{body}</button>;
}

interface ItemContext {
  inspector: ContextInspector;
  activeProfile: string;
  onView: (item: ContextInventoryItem) => void;
  toggleFor: (item: ContextInventoryItem) => ItemToggle | null;
}

function ItemList({ items, ...context }: { items: ContextInventoryItem[] } & ItemContext) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST_ROWS);
  return (
    <>
      <ul className={s.items}>
        {shown.map((item) => <ItemRow key={item.id} item={item} {...context} />)}
      </ul>
      {shown.length < items.length ? (
        <button type="button" className={s.more} onClick={() => setAll(true)}>显示全部 {items.length} 项</button>
      ) : null}
    </>
  );
}

function ItemRow({ item, inspector, activeProfile, onView, toggleFor }: { item: ContextInventoryItem } & ItemContext) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const title = contextItemTitle(item);
  const route = contextItemRoute(item, inspector.profile, activeProfile);
  const toggle = toggleFor(item);
  const tools = [...(item.tools ?? [])].sort((a, b) => b.tokens - a.tokens);
  return (
    <li>
      <div className={s.item} data-off={toggle && !toggle.on ? "true" : undefined}>
        {tools.length > 0 ? (
          <button type="button" className={s.itemName} aria-expanded={open} title={item.path || item.name} onClick={() => setOpen(!open)}>
            <span>{title}</span><small>{tools.length} 个工具</small>
          </button>
        ) : (
          <span className={s.itemName} title={item.path || item.name}>
            <span>{title}</span>{item.count && item.count > 1 ? <small>{item.count} 条</small> : null}
          </span>
        )}
        <span className={s.number}>{formatTokens(item.tokens)}</span>
        <span className={s.actions}>
          {item.has_text ? (
            <button type="button" className={s.icon} title="看原文" aria-label={`看「${title}」的原文`} onClick={() => onView(item)}>
              <UiEyeIcon size={16} />
            </button>
          ) : null}
          {route ? (
            <button type="button" className={s.icon} title="打开对应页面" aria-label={`打开「${title}」所在的页面`} onClick={() => navigate(route)}>
              <NavExternalIcon size={16} />
            </button>
          ) : null}
          {toggle ? <Switch toggle={toggle} label={title} /> : null}
        </span>
      </div>
      <Collapsible open={open}>
        <ul className={s.tools}>
          {tools.map((tool) => (
            <li key={tool.id} className={s.item}>
              <span className={s.itemName} title={tool.name}><code>{tool.name}</code></span>
              <span className={s.number}>{formatTokens(tool.tokens)}</span>
              <span className={s.actions}>
                <button
                  type="button"
                  className={s.icon}
                  title="看原文"
                  aria-label={`看「${tool.name}」的原文`}
                  onClick={() => onView({ ...tool, kind: "tool", has_text: true })}
                >
                  <UiEyeIcon size={16} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      </Collapsible>
    </li>
  );
}

function Switch({ toggle, label }: { toggle: ItemToggle; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      className={s.switch}
      aria-checked={toggle.on}
      aria-label={label}
      title={toggle.on ? "关闭" : "开启"}
      disabled={toggle.pending}
      onClick={toggle.flip}
    />
  );
}

/** 关掉的工具集不在上下文里，明细里看不到；列在这里，才能再打开。 */
function ClosedToolsets({ toggles }: { toggles: ReturnType<typeof useContextToggles> }) {
  const [open, setOpen] = useState(false);
  const { closedToolsets } = toggles;
  if (closedToolsets.length === 0) return null;
  return (
    <>
      <button type="button" className={s.more} aria-expanded={open} onClick={() => setOpen(!open)}>
        没有开启的工具集 {closedToolsets.length} 个
      </button>
      <Collapsible open={open}>
        <ul className={s.items}>
          {closedToolsets.map(({ row, toggle }) => (
            <li key={row.name} className={s.item} data-off="true">
              <span className={s.itemName} title={row.description || row.name}>
                <span>{toolsetLabel(row.name, row.label)}</span>
                {row.configured === false ? <small>需要先配置</small> : null}
              </span>
              <span className={s.actions}>
                <Switch toggle={toggle} label={toolsetLabel(row.name, row.label)} />
              </span>
            </li>
          ))}
        </ul>
      </Collapsible>
    </>
  );
}

function Compaction({ data, inspector, busy, onDone }: {
  data: ContextInventoryResult;
  inspector: ContextInspector;
  busy: boolean;
  onDone: () => void;
}) {
  const [compressing, setCompressing] = useState(false);
  const { compression } = data;
  const { untilCompaction } = contextLayout(data);
  const config = useConfig(Boolean(compression?.enabled), inspector.profile);
  const save = useSaveCompressionThreshold(inspector.profile);

  const configured = Number((config.data?.compression as { threshold?: unknown } | undefined)?.threshold);
  const effective = compression && data.context_max > 0
    ? Math.round((compression.threshold_tokens / data.context_max) * 100)
    : 0;
  // 配置里的值低于下限时，内核按下限算，这里也按下限显示。
  const current = configured > 0
    ? Math.max(Math.round(configured * 100), compression?.min_threshold_percent ?? 0)
    : effective;
  const choices = thresholdChoices(compression?.min_threshold_percent ?? 0);
  const options = choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);

  const compress = async () => {
    setCompressing(true);
    try {
      await inspector.onCompress?.();
    } finally {
      setCompressing(false);
      onDone();
    }
  };
  if (!compression && !inspector.onCompress) return null;
  return (
    <footer className={s.compaction}>
      {compression ? (
        <div className={s.compactionText}>
          <span>
            {!compression.enabled
              ? "自动压缩已关闭"
              : untilCompaction === 0
                ? "已到自动压缩的位置，下一条消息会先压缩"
                : `离自动压缩还有 ${formatTokens(untilCompaction ?? 0)}`}
          </span>
          {compression.count > 0 ? (
            <small>
              已压缩 {compression.count} 次{compression.last_at ? `，上次在${relativeTime(compression.last_at)}` : ""}
            </small>
          ) : null}
        </div>
      ) : null}
      {inspector.onCompress ? (
        <Button size="sm" variant="outline" loading={compressing} disabled={busy || compressing} onClick={() => void compress()}>
          立即压缩
        </Button>
      ) : null}
      {compression?.enabled ? (
        <label className={s.threshold}>
          <span>用到多少时自动压缩</span>
          <Select
            aria-label="用到多少时自动压缩"
            value={String(current)}
            disabled={save.isPending}
            onChange={(event) => save.mutate(Number(event.target.value), {
              onSuccess: () => {
                if (inspector.onSettingsChanged) inspector.onSettingsChanged();
                else onDone();
              },
            })}
          >
            {options.map((percent) => <option key={percent} value={percent}>{percent}%</option>)}
          </Select>
          <small>
            {save.isError
              ? `没有保存成功：${save.error.message}`
              : `对这个档案的所有对话生效，从下一条消息起按新的值算。${
                compression.min_threshold_percent > 0 ? `这个模型最低 ${compression.min_threshold_percent}%。` : ""}`}
          </small>
        </label>
      ) : null}
    </footer>
  );
}

function ItemText({ sessionId, profile, item, onBack }: {
  profile?: string;
  sessionId: string;
  item: ContextInventoryItem;
  onBack: () => void;
}) {
  // 技能有两份文字：启动时的一行简介，和调用时才加载的 SKILL.md 全文。
  const [full, setFull] = useState(false);
  const hasFull = item.kind === "skill" && Boolean(item.on_demand_tokens);
  const text = useContextItemText(sessionId, full ? `skill_file:${item.name}` : item.id, profile);
  const deferred = item.id.startsWith("deferred:");
  return (
    <div className={s.root}>
      <header className={s.head}>
        <strong>{contextItemTitle(item)}</strong>
        <Button size="sm" variant="ghost" onClick={onBack}>返回</Button>
      </header>
      {hasFull ? (
        <div className={s.tabs} role="tablist" aria-label="看哪一份">
          <button type="button" role="tab" aria-selected={!full} onClick={() => setFull(false)}>
            启动时放入 {formatTokens(item.tokens)}
          </button>
          <button type="button" role="tab" aria-selected={full} onClick={() => setFull(true)}>
            调用时加载 {formatTokens(item.on_demand_tokens ?? 0)}
          </button>
        </div>
      ) : null}
      <p className={s.note}>
        {full || deferred
          ? "这一份现在不在上下文里，用到时才加载。"
          : "下面是现在放在上下文里的原文。"}
        {text.data?.masked ? "其中的密钥和令牌已经遮住，实际发送的内容没有改动。" : ""}
      </p>
      {text.isError
        ? <p className={s.error} role="alert">没有读取到原文：{text.error.message}</p>
        : <pre className={s.text} tabIndex={0}>{text.data?.text ?? "正在读取…"}</pre>}
    </div>
  );
}
