import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import type { ProfileSummary } from "@hermes/protocol";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { CtrlPlusIcon, NavAgentIcon } from "@hermes/icons";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { AgentAvatar, AgentBlobAvatar } from "@/components/bots/agent-avatar";
import { AgentCreateDialog } from "@/components/bots/agent-create-dialog";
import { AgentEditDialog } from "@/components/bots/agent-edit-dialog";
import { AgentSessionsDropdown } from "@/components/bots/agent-sessions-dropdown";
import { ProfileSoulDialog } from "@/components/profiles/profile-editors";
import {
  modelChoiceKey,
  parseModelChoiceKey,
  ProfileModelSelect,
  useModelChoices,
  type ModelChoice,
} from "@/components/profiles/profile-model-select";
import {
  useAgents,
  useOpenAgentChat,
  useProvisionChiefOfStaff,
  useUpdateAgent,
} from "@/hooks/use-agents";
import { useSetProfileModel } from "@/hooks/use-profiles";
import {
  CHIEF_OF_STAFF_DEFAULT_BLOB,
  CHIEF_OF_STAFF_PROFILE,
  detachFollowDefaultModel,
} from "@/lib/bots/default-chief-of-staff";
import { agentHandle, agentLabel, type Agent, type RosterProfile } from "@/lib/bots/roster";
import { groupErrorText } from "@/lib/group-chat/labels";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { SectionShell } from "./section-shell";
import s from "./agents.module.css";

function toProfileSummary(agent: Agent): ProfileSummary {
  return {
    name: agent.name,
    path: "",
    is_default: agent.isDefault,
    model: agent.model || null,
    provider: agent.provider || null,
    has_env: false,
    skill_count: 0,
    gateway_running: false,
    description: agent.description,
    description_auto: false,
    distribution_name: null,
    distribution_version: null,
    distribution_source: null,
    has_alias: false,
  };
}

function AgentItem({
  agent,
  busy,
  modelChoices,
  modelsLoading,
  modelsError,
  onSoul,
  onEdit,
  onShowInSidebar,
  onRemove,
  onModelError,
  onModelErrorClear,
}: {
  agent: Agent;
  busy: boolean;
  modelChoices: ModelChoice[];
  modelsLoading: boolean;
  modelsError: boolean;
  onSoul: () => void;
  onEdit: () => void;
  onShowInSidebar: () => void;
  onRemove: () => void;
  onModelError: (agentName: string, label: string, message: string) => void;
  onModelErrorClear: (agentName: string) => void;
}) {
  const queryClient = useQueryClient();
  const setModel = useSetProfileModel();
  const [confirming, setConfirming] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [optimisticKey, setOptimisticKey] = useState<string | null>(null);
  const rowRef = useRef<HTMLLIElement | null>(null);

  const serverKey =
    agent.provider && agent.model ? modelChoiceKey(agent.provider, agent.model) : "";

  useEffect(() => {
    setOptimisticKey(null);
  }, [serverKey]);

  const effectiveKey = savingKey ?? optimisticKey ?? serverKey;
  const isSaving = savingKey !== null;

  const { rowChoices, noneLabel } = useMemo(() => {
    if (effectiveKey) {
      if (modelChoices.some((c) => c.key === effectiveKey)) {
        return { rowChoices: modelChoices, noneLabel: undefined };
      }
      const parsed = parseModelChoiceKey(effectiveKey);
      if (parsed) {
        const currentChoice: ModelChoice = {
          provider: parsed.provider,
          model: parsed.model,
          key: effectiveKey,
          label: `${parsed.provider} · ${parsed.model}`,
        };
        return { rowChoices: [currentChoice, ...modelChoices], noneLabel: undefined };
      }
    }
    if (agent.model) {
      return { rowChoices: modelChoices, noneLabel: agent.model };
    }
    if (modelsLoading) {
      return { rowChoices: modelChoices, noneLabel: "加载模型…" };
    }
    if (modelsError) {
      return { rowChoices: modelChoices, noneLabel: "模型列表读取失败" };
    }
    if (modelChoices.length === 0) {
      return { rowChoices: modelChoices, noneLabel: "未配置可用模型" };
    }
    return {
      rowChoices: modelChoices,
      noneLabel: agent.meta.followDefaultModel ? "跟随默认模型" : "未指定模型",
    };
  }, [agent.meta.followDefaultModel, agent.model, effectiveKey, modelChoices, modelsError, modelsLoading]);

  const selectedLabel =
    rowChoices.find((c) => c.key === effectiveKey)?.label ?? noneLabel ?? "模型";
  const controlTitle =
    !modelsLoading && modelChoices.length === 0
      ? `${selectedLabel}（请先到「模型」页配置可用服务商）`
      : selectedLabel;
  const selectDisabled = busy || isSaving || modelsLoading || modelChoices.length === 0;

  const handleModelChange = (nextKey: string) => {
    if (!nextKey || nextKey === effectiveKey) return;
    const parsed = parseModelChoiceKey(nextKey);
    if (!parsed) return;
    setSavingKey(nextKey);
    onModelErrorClear(agent.name);
    setModel.mutate(
      { name: agent.name, provider: parsed.provider, model: parsed.model },
      {
        onSuccess: () => {
          setSavingKey(null);
          setOptimisticKey(nextKey);
          void detachFollowDefaultModel(agent.name, { queryClient });
        },
        onError: (err) => {
          setSavingKey(null);
          setOptimisticKey(null);
          onModelError(
            agent.name,
            agent.label,
            err instanceof Error && err.message ? err.message : "操作失败",
          );
        },
      },
    );
  };

  return (
    <li ref={rowRef} className={s.item} data-hidden={agent.hidden ? "true" : undefined}>
      <div className={s.itemMain}>
        <div className={s.itemIdentity}>
          <AgentAvatar
            agent={agent}
            size={32}
            tier="interactive"
            state={agent.hidden ? "sleep" : "idle"}
            trackRef={rowRef}
          />
          <div className={s.itemText}>
            <div className={s.itemName}>
              <span className={s.itemLabel}>{agent.label}</span>
              <span className={s.handle}>@{agent.handle}</span>
              {agent.hidden ? <span className={s.tag}>已隐藏</span> : null}
            </div>
            <div className={s.itemMeta}>
              {stripMarkdownPreview(agent.description) || "还没有简介"}
            </div>
          </div>
        </div>

        {confirming ? (
          <div className={s.confirmControls}>
            <span className={s.confirmText}>
              移出后它不再是智能体，档案保留。它的常驻对话不会出现在侧栏里，重新设为智能体就能找回。
            </span>
            <span className={s.confirmButtons}>
              <Button size="xs" variant="solid" tone="danger" disabled={busy} onClick={onRemove}>
                移出
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
                取消
              </Button>
            </span>
          </div>
        ) : (
          <div className={s.itemControls}>
            <div
              className={s.modelControl}
              title={controlTitle}
              aria-busy={isSaving ? "true" : undefined}
              data-saving={isSaving ? "true" : undefined}
            >
              <div className={s.modelSelectWrap}>
                <ProfileModelSelect
                  id={`agent-model-${agent.name}`}
                  value={effectiveKey}
                  onChange={handleModelChange}
                  choices={rowChoices}
                  noneLabel={noneLabel}
                  disabled={selectDisabled}
                />
              </div>
              {isSaving ? (
                <span className={s.modelSaving} role="status" aria-label="正在保存模型">
                  <LoadingIndicator size="xs" />
                </span>
              ) : null}
            </div>
            <div className={s.itemActions}>
              {agent.hidden ? (
                <Button size="xs" variant="outline" disabled={busy} onClick={onShowInSidebar}>
                  在侧栏显示
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" disabled={busy} onClick={onSoul}>
                人设
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={onEdit}>
                编辑
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>
                移出名册
              </Button>
            </div>
          </div>
        )}
      </div>
      <AgentSessionsDropdown
        profileName={agent.name}
        label={agent.label}
        canonical={agent.canonical}
        isAgent
        agent={agent}
      />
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
  const modelText = profile.model
    ? profile.provider
      ? `${profile.provider} · ${profile.model}`
      : profile.model
    : "";

  return (
    <li ref={rowRef} className={s.item}>
      <div className={s.itemMain}>
        <div className={s.itemIdentity}>
          <AgentAvatar
            agent={{ name: profile.name, label, hasAvatar: profile.hasAvatar }}
            size={32}
            tier="interactive"
            trackRef={rowRef}
          />
          <div className={s.itemText}>
            <div className={s.itemName}>
              <span className={s.itemLabel}>{label}</span>
              <span className={s.handle}>@{handle}</span>
            </div>
            <div className={s.itemMeta}>
              {stripMarkdownPreview(profile.description) || "还没有简介"}
            </div>
          </div>
        </div>
        <div className={s.itemControls}>
          {modelText ? (
            <span className={s.profileModelTag} title={modelText}>
              {modelText}
            </span>
          ) : null}
          <div className={s.itemActions}>
            <Button size="xs" variant="outline" disabled={busy} onClick={onAdd}>
              设为智能体
            </Button>
          </div>
        </div>
      </div>
      <AgentSessionsDropdown
        profileName={profile.name}
        label={label}
        canonical={null}
        isAgent={false}
      />
    </li>
  );
}

/**
 * 智能体页：名册、新建、行内切换模型、编辑人设与资料、恢复已隐藏智能体和移出名册。
 * 一个智能体就是一个档案；这里只改档案上的智能体标记，不删档案。
 */
export function AgentsRoute() {
  const [params, setParams] = useSearchParams();
  const { profiles, agents, others, isLoading, isError, error, refetch } = useAgents();
  const { choices: modelChoices, loading: modelsLoading, error: modelsError } = useModelChoices();
  const open = useOpenAgentChat();
  const update = useUpdateAgent();
  const provisionChief = useProvisionChiefOfStaff();
  const [soulAgentName, setSoulAgentName] = useState<string | null>(null);
  const [modelError, setModelError] = useState<{ agentName: string; message: string } | null>(null);

  const creating = params.get("new") === "1";
  // `?edit=名字`：侧栏菜单「编辑智能体」也走这里。
  const editing = agents.find((agent) => agent.name === params.get("edit"));
  const soulAgent = soulAgentName
    ? agents.find((agent) => agent.name === soulAgentName)
    : undefined;
  const names = profiles.map((p) => p.name);
  const hasChiefOfStaff = profiles.some((p) => p.name === CHIEF_OF_STAFF_PROFILE);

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
      <div className={s.layout} data-tour="agents-roster">
        <ContentActionStrip
          className={s.actionStrip}
          lead="在智能体的对话里说「问问 @某某……」，它会自己把问题发给对方，对方回完再接着回答你。智能体之间传话要靠内核网关，多个智能体协作或群聊时桌面端会自动运行网关。"
          actions={
            !showEmptyCard && !isLoading ? (
              <div className={s.headerActions}>
                {!hasChiefOfStaff && (
                  <Button
                    variant="outline"
                    size="md"
                    loading={provisionChief.isPending}
                    data-testid="agents-enable-chief-of-staff-btn"
                    onClick={() => provisionChief.mutate()}
                  >
                    一键启用默认幕僚长
                  </Button>
                )}
                <Button
                  variant="solid"
                  tone="accent"
                  size="md"
                  leadingIcon={<CtrlPlusIcon size={16} />}
                  onClick={() => setCreating(true)}
                >
                  新建智能体
                </Button>
              </div>
            ) : undefined
          }
        />

        {update.error ? (
          <div className={s.banner} data-tone="error" role="alert">
            {update.error.message}
          </div>
        ) : null}
        {modelError ? (
          <div className={s.banner} data-tone="error" role="alert">
            {modelError.message}
          </div>
        ) : null}
        {open.error ? (
          <div className={s.banner} data-tone="error" role="alert">
            没能打开对话：{open.error.message}
          </div>
        ) : null}
        {provisionChief.error ? (
          <div className={s.banner} data-tone="error" role="alert">
            没能启用默认幕僚长：{provisionChief.error.message}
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
                {!hasChiefOfStaff ? (
                  <AgentBlobAvatar
                    agent={{ name: CHIEF_OF_STAFF_PROFILE, blob: CHIEF_OF_STAFF_DEFAULT_BLOB }}
                    size={40}
                  />
                ) : (
                  <NavAgentIcon size={28} />
                )}
                <h2>还没有智能体</h2>
                <p>
                  可以先一键启用内置的「幕僚长」长期助理，自动沿用主模型并沉淀你的工作背景与偏好；
                  也可以新建自定义角色（如「资料研究员」「审稿人」）多角色协作。
                </p>
                <div className={s.emptyActions}>
                  {!hasChiefOfStaff && (
                    <Button
                      variant="solid"
                      tone="accent"
                      loading={provisionChief.isPending}
                      data-testid="agents-empty-enable-chief-of-staff-btn"
                      onClick={() => provisionChief.mutate()}
                    >
                      一键启用默认幕僚长
                    </Button>
                  )}
                  <Button
                    variant={hasChiefOfStaff ? "solid" : "outline"}
                    tone={hasChiefOfStaff ? "accent" : "neutral"}
                    onClick={() => setCreating(true)}
                  >
                    新建智能体
                  </Button>
                </div>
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
                      modelChoices={modelChoices}
                      modelsLoading={modelsLoading}
                      modelsError={modelsError}
                      onSoul={() => setSoulAgentName(agent.name)}
                      onEdit={() => setParam("edit", agent.name)}
                      onShowInSidebar={() =>
                        update.mutate({ name: agent.name, patch: { hidden: false } })
                      }
                      onRemove={() => update.mutate({ name: agent.name, patch: null })}
                      onModelError={(agentName, label, message) =>
                        setModelError({
                          agentName,
                          message: `没能切换 ${label} 的模型：${message}`,
                        })
                      }
                      onModelErrorClear={(agentName) =>
                        setModelError((prev) => (prev?.agentName === agentName ? null : prev))
                      }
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
      {soulAgent ? (
        <ProfileSoulDialog
          key={soulAgent.name}
          profile={toProfileSummary(soulAgent)}
          onClose={() => setSoulAgentName(null)}
        />
      ) : null}
      {editing ? (
        <AgentEditDialog key={editing.name} agent={editing} onClose={() => setParam("edit", null)} />
      ) : null}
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
