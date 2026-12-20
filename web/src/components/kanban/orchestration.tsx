// 编排设置：编排者档案、默认负责人、自动分解分诊任务，以及分解器路由用的档案说明。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/orchestration.tsx
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input } from "@hermes/shared-ui";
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
import { errText } from "@/lib/kanban/format";
import { K } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import type { KanbanProfile } from "@/lib/kanban/types";
import { FieldLabel, Switch } from "./primitives";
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
      <select
        className={s.select}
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
      </select>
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

export function OrchestrationPanel() {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const { data: settings } = useQuery({ queryKey: orchestrationKey(scope), queryFn: fetchOrchestration });
  const { data: roster } = useQuery({ queryKey: profilesKey(scope), queryFn: fetchProfiles, staleTime: 60_000 });

  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => saveOrchestration(patch),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: orchestrationKey(scope) }),
  });

  if (!settings || !roster) return null;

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
          onSave={(name) => save.mutate({ default_assignee: name })}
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
