import { useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { CtrlPlusIcon, NavAgentIcon } from "@hermes/icons";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import { AgentCreateDialog } from "@/components/bots/agent-create-dialog";
import { AgentEditDialog } from "@/components/bots/agent-edit-dialog";
import { useAgents, useOpenAgentChat, useUpdateAgent } from "@/hooks/use-agents";
import { agentHandle, agentLabel, type Agent, type RosterProfile } from "@/lib/bots/roster";
import { groupErrorText } from "@/lib/group-chat/labels";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { SectionShell } from "./section-shell";
import s from "./agents.module.css";

function AgentItem({
  agent,
  busy,
  onOpen,
  onEdit,
  onToggleHidden,
  onRemove,
}: {
  agent: Agent;
  busy: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onToggleHidden: () => void;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const rowRef = useRef<HTMLLIElement | null>(null);
  return (
    <li ref={rowRef} className={s.item} data-hidden={agent.hidden ? "true" : undefined}>
      <AgentAvatar
        agent={agent}
        size={32}
        tier="interactive"
        state={agent.hidden ? "sleep" : "idle"}
        trackRef={rowRef}
      />
      <div className={s.itemText}>
        <div className={s.itemName}>
          <span>{agent.label}</span>
          <span className={s.handle}>@{agent.handle}</span>
          {agent.hidden ? <span className={s.tag}>已隐藏</span> : null}
        </div>
        <div className={s.itemMeta}>
          {stripMarkdownPreview(agent.description) || "还没有简介"}
          {agent.model ? ` · ${agent.model}` : ""}
        </div>
      </div>
      <div className={s.itemActions}>
        {confirming ? (
          <>
            <span className={s.confirmText}>移出后它不再是智能体，档案保留。它的常驻对话不会出现在侧栏里，重新设为智能体就能找回。</span>
            <Button size="xs" variant="solid" tone="danger" disabled={busy} onClick={onRemove}>
              移出
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
              取消
            </Button>
          </>
        ) : (
          <>
            <Button size="xs" variant="solid" tone="accent" onClick={onOpen}>
              对话
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={onEdit}>
              编辑
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={onToggleHidden}>
              {agent.hidden ? "在侧栏显示" : "从侧栏隐藏"}
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>
              移出名册
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

function ProfileItem({
  profile,
  handle,
  busy,
  onAdd,
}: {
  profile: RosterProfile;
  handle: string;
  busy: boolean;
  onAdd: () => void;
}) {
  const label = agentLabel(profile, null);
  const rowRef = useRef<HTMLLIElement | null>(null);
  return (
    <li ref={rowRef} className={s.item}>
      <AgentAvatar
        agent={{ name: profile.name, label, hasAvatar: profile.hasAvatar }}
        size={32}
        tier="interactive"
        trackRef={rowRef}
      />
      <div className={s.itemText}>
        <div className={s.itemName}>
          <span>{label}</span>
          <span className={s.handle}>@{handle}</span>
        </div>
        <div className={s.itemMeta}>{stripMarkdownPreview(profile.description) || profile.model || "档案"}</div>
      </div>
      <div className={s.itemActions}>
        <Button size="xs" variant="outline" disabled={busy} onClick={onAdd}>
          设为智能体
        </Button>
      </div>
    </li>
  );
}

/**
 * 智能体页：名册、新建、把已有档案设为智能体、隐藏和移出。
 * 一个智能体就是一个档案；这里只改档案上的智能体标记，不删档案。
 */
export function AgentsRoute() {
  const [params, setParams] = useSearchParams();
  const { profiles, agents, others, isLoading, isError, error, refetch } = useAgents();
  const open = useOpenAgentChat();
  const update = useUpdateAgent();
  const creating = params.get("new") === "1";
  // `?edit=名字`：侧栏菜单「编辑智能体」也走这里。
  const editing = agents.find((agent) => agent.name === params.get("edit"));
  const names = profiles.map((p) => p.name);

  const setParam = (key: "new" | "edit", value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const setCreating = (value: boolean) => setParam("new", value ? "1" : null);

  const busyName = update.isPending ? update.variables?.name : undefined;

  const showEmptyCard = !isLoading && !isError && agents.length === 0;

  return (
    <SectionShell
      title="智能体"
      sub="每个智能体是一个档案，有自己的模型、人设和记忆，还有一个一直在的对话"
    >
      <div className={s.layout}>
        <ContentActionStrip
          className={s.actionStrip}
          lead="在智能体的对话里说「问问 @某某……」，它会自己把问题发给对方，对方回完再接着回答你。智能体之间传话要靠内核网关，有智能体时桌面端会让它一直运行。"
          actions={
            !showEmptyCard && !isLoading ? (
              <Button
                variant="solid"
                tone="accent"
                size="md"
                leadingIcon={<CtrlPlusIcon size={16} />}
                onClick={() => setCreating(true)}
              >
                新建智能体
              </Button>
            ) : undefined
          }
        />

        {update.error ? (
          <div className={s.banner} data-tone="error" role="alert">
            {update.error.message}
          </div>
        ) : null}
        {open.error ? (
          <div className={s.banner} data-tone="error" role="alert">
            没能打开对话：{open.error.message}
          </div>
        ) : null}

        {isLoading ? (
          <div className={s.loading}>
            <LoadingIndicator size="sm" />
          </div>
        ) : isError ? (
          <div className={s.banner} data-tone="error">
            读取档案失败：{groupErrorText(error)}
            <Button size="xs" variant="ghost" onClick={refetch}>
              重试
            </Button>
          </div>
        ) : (
          <>
            {agents.length === 0 ? (
              <div className={s.empty}>
                <NavAgentIcon size={28} />
                <h2>还没有智能体</h2>
                <p>
                  比如建一个「资料研究员」专门查资料、一个「审稿人」专门挑毛病。你跟其中一个说「让审稿人看看」，
                  它们会自己传话。也可以把已有的档案直接设为智能体。
                </p>
                <Button variant="solid" tone="accent" onClick={() => setCreating(true)}>
                  新建智能体
                </Button>
              </div>
            ) : (
              <section>
                <h2 className={s.heading}>智能体</h2>
                <ul className={s.list}>
                  {agents.map((agent) => (
                    <AgentItem
                      key={agent.name}
                      agent={agent}
                      busy={busyName === agent.name}
                      onOpen={() => open.mutate(agent.name)}
                      onEdit={() => setParam("edit", agent.name)}
                      onToggleHidden={() => update.mutate({ name: agent.name, patch: { hidden: !agent.hidden } })}
                      onRemove={() => update.mutate({ name: agent.name, patch: null })}
                    />
                  ))}
                </ul>
              </section>
            )}

            {others.length > 0 ? (
              <section>
                <h2 className={s.heading}>其他档案</h2>
                <ul className={s.list}>
                  {others.map((profile) => (
                    <ProfileItem
                      key={profile.name}
                      profile={profile}
                      handle={agentHandle(profile.name, names)}
                      busy={busyName === profile.name}
                      onAdd={() => update.mutate({ name: profile.name, patch: { hidden: false } })}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>
      {editing ? <AgentEditDialog key={editing.name} agent={editing} onClose={() => setParam("edit", null)} /> : null}
      {creating ? (
        <AgentCreateDialog
          profiles={profiles}
          onClose={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false);
            open.mutate(name);
          }}
        />
      ) : null}
    </SectionShell>
  );
}
