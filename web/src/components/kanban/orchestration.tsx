// 编排设置：编排者档案、默认负责人、自动分解分诊任务，以及分解器路由用的档案说明。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/orchestration.tsx
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input, LoadingState, Select } from "@hermes/shared-ui";
import {
  autoDescribeProfile,
  fetchOrchestration,
  fetchProfiles,
  orchestrationKey,
  profilesKey,
  saveOrchestration,
  saveProfileDescription,
  useKanbanScope,
} from "@/lib/kanban/api";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { gatewayRestartButtonLabel } from "@/lib/gateway-restart";
import { errText } from "@/lib/kanban/format";
import { K } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import { SEVERITY_TONE, type KanbanProfile } from "@/lib/kanban/types";
import { runtime } from "@/lib/runtime";
import { Callout, FieldLabel, Switch } from "./primitives";
import s from "./kanban.module.css";

const DEFAULT_SENTINEL = "__default__";

function ProfilePicker({
  label,
  onSave,
  profiles,
  value,
}: {
  label: string;
  onSave: (name: string) => void;
  profiles: KanbanProfile[];
  value: string;
}) {
  return (
    <label className={s.field}>
      <FieldLabel>{label}</FieldLabel>
      <Select
        aria-label={label}
        value={value || DEFAULT_SENTINEL}
        onChange={(event) => onSave(event.target.value === DEFAULT_SENTINEL ? "" : event.target.value)}
      >
        <option value={DEFAULT_SENTINEL}>{K.defaultParen}</option>
        {profiles.map((profile) => (
          <option key={profile.name} value={profile.name}>
            {profile.name}
          </option>
        ))}
      </Select>
    </label>
  );
}

function ProfileDescriptionRow({ profile }: { profile: KanbanProfile }) {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const [draft, setDraft] = useState(profile.description);
  const invalidate = () => void qc.invalidateQueries({ queryKey: profilesKey(scope) });

  const save = useMutation({
    mutationFn: () => saveProfileDescription(profile.name, draft.trim()),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: invalidate,
  });
  const auto = useMutation({
    mutationFn: () => autoDescribeProfile(profile.name),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (result) => {
      if (result.ok) {
        setDraft(result.description ?? "");
        invalidate();
      } else {
        kanbanNotify({ kind: "warning", message: result.reason || "自动生成说明失败" });
      }
    },
  });

  return (
    <div className={s.profileRow}>
      <span className={s.profileName}>
        {profile.name}
        {profile.is_default ? <span className={s.muted}> {K.defaultParen}</span> : null}
      </span>
      <Input
        controlSize="sm"
        aria-label={`${profile.name} 的说明`}
        placeholder={K.profileGoodAt}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <Button
        size="xs"
        variant="outline"
        disabled={save.isPending || draft.trim() === profile.description}
        onClick={() => save.mutate()}
      >
        {K.save}
      </Button>
      <Button size="xs" variant="ghost" loading={auto.isPending} disabled={auto.isPending} onClick={() => auto.mutate()}>
        {K.auto}
      </Button>
    </div>
  );
}

/**
 * 改了默认负责人之后的提示：内核网关里的调度器只在启动时读这项（cn.4 没有重新读取的接口），
 * 不重启网关就还按旧值派活。内置内核给“重启网关”按钮（和状态栏同一个动作）；
 * 连的是外部 Hermes 时网关归它自己管，只提示。重启成功后提示消失。
 */
function DefaultAssigneeRestartNotice({ onDone }: { onDone: () => void }) {
  const restart = useGatewayRestartAction();
  const attached = runtime.isAttached();
  useEffect(() => {
    if (restart.phase !== "success") return;
    kanbanNotify({ kind: "success", message: restart.message || "网关已重启" });
    onDone();
  }, [onDone, restart.message, restart.phase]);
  return (
    <Callout title={attached ? K.defaultAssigneeRestartAttached : K.defaultAssigneeRestartTitle} tone={SEVERITY_TONE.warning}>
      {attached ? null : (
        <div className={s.restartRow}>
          <p className={s.hint}>{K.defaultAssigneeRestartBody}</p>
          <Button
            size="xs"
            variant="outline"
            loading={restart.busy}
            disabled={restart.locked}
            onClick={() => void restart.restart()}
          >
            {gatewayRestartButtonLabel(restart.phase)}
          </Button>
        </div>
      )}
      {!attached && restart.phase === "error" && restart.message ? <p className={s.hint}>{restart.message}</p> : null}
    </Callout>
  );
}

export function OrchestrationPanel() {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const settingsQuery = useQuery({ queryKey: orchestrationKey(scope), queryFn: fetchOrchestration });
  const rosterQuery = useQuery({ queryKey: profilesKey(scope), queryFn: fetchProfiles, staleTime: 60_000 });
  const settings = settingsQuery.data;
  const roster = rosterQuery.data;
  const [assigneeChanged, setAssigneeChanged] = useState(false);

  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => saveOrchestration(patch),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (_data, patch) => {
      if ("default_assignee" in patch) setAssigneeChanged(true);
      void qc.invalidateQueries({ queryKey: orchestrationKey(scope) });
    },
  });

  if (!settings || !roster) {
    const failed = [settingsQuery, rosterQuery].filter((query) => query.isError);
    if (!failed.length) return <LoadingState label="正在加载编排设置…" />;
    return (
      <div className={s.orchestrationRow} role="alert">
        <span className={s.dangerText}>编排设置加载失败：{errText(failed[0].error)}</span>
        <Button size="xs" variant="outline" onClick={() => failed.forEach((query) => void query.refetch())}>
          重试
        </Button>
      </div>
    );
  }

  return (
    <section className={s.orchestration} aria-label={K.orchestrationSettings}>
      <div className={s.orchestrationRow}>
        <ProfilePicker
          label={K.orchestratorProfile}
          onSave={(name) => save.mutate({ orchestrator_profile: name })}
          profiles={roster.profiles}
          value={settings.orchestrator_profile}
        />
        <ProfilePicker
          label={K.defaultAssignee}
          onSave={(name) => {
            if (name !== settings.default_assignee) save.mutate({ default_assignee: name });
          }}
          profiles={roster.profiles}
          value={settings.default_assignee}
        />
        <label className={s.switchLabel}>
          <Switch
            label={K.autoDecompose}
            checked={settings.auto_decompose}
            onCheckedChange={(checked) => save.mutate({ auto_decompose: checked })}
          />
          {K.autoDecompose}
        </label>
      </div>
      {assigneeChanged ? <DefaultAssigneeRestartNotice onDone={() => setAssigneeChanged(false)} /> : null}
      <div className={s.profileList}>
        <FieldLabel>{K.profileDescriptions}</FieldLabel>
        <p className={s.hint}>{K.profileDescriptionsHint}</p>
        {roster.profiles.map((profile) => (
          <ProfileDescriptionRow key={`${profile.name}:${profile.description}`} profile={profile} />
        ))}
      </div>
    </section>
  );
}
