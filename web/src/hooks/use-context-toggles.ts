import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ContextInventoryItem, ToolsetInfo } from "@hermes/protocol";
import {
  CONTEXT_INVENTORY_KEY,
  useToggleToolset,
  useToolsets,
  type ContextInspector,
} from "@/hooks/use-context-inventory";
import { reloadMcp, useMcpServersFull, useSetMcpEnabled } from "@/hooks/use-mcp";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useBundledSkills, useSkills, useToggleSkill } from "@/hooks/use-skills";
import { configurableToolset } from "@/lib/context-inventory";
import { isRequiredCoreSkill } from "@/lib/required-skills";

export interface ItemToggle {
  on: boolean;
  pending: boolean;
  flip: () => void;
}

/**
 * 占用明细里能就地开关的项：技能、工具集、MCP 服务器。开关的状态读各自的配置，不看上下文里有没有，
 * 因为已经开始的对话在改动之后还会带着原来的内容。
 */
export function useContextToggles(inspector: ContextInspector, enabled: boolean) {
  const { profile } = inspector;
  const activeProfile = useActiveProfileName();
  const isCrossProfile = Boolean(profile && profile !== activeProfile);
  const qc = useQueryClient();
  const skills = useSkills(profile);
  const bundled = useBundledSkills(profile);
  const toggleSkill = useToggleSkill(profile);
  const toolsets = useToolsets(enabled, profile);
  const toggleToolset = useToggleToolset(profile);
  const servers = useMcpServersFull();
  const setMcp = useSetMcpEnabled();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");

  const run = (id: string, write: () => Promise<unknown>) => () => {
    setPending(id);
    setError("");
    void write()
      .then(() => {
        // 新对话页换一个会话重新取；已经开始的对话直接再取一次（MCP 的改动马上生效）。
        if (inspector.onSettingsChanged) inspector.onSettingsChanged();
        else void qc.invalidateQueries({ queryKey: [CONTEXT_INVENTORY_KEY, inspector.key] });
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setPending(null));
  };
  const make = (id: string, on: boolean, write: () => Promise<unknown>): ItemToggle =>
    ({ on, pending: pending === id, flip: run(id, write) });
  const toolsetToggle = (row: ToolsetInfo) =>
    make(`toolset:${row.name}`, row.enabled, () =>
      toggleToolset.mutateAsync({ name: row.name, enabled: !row.enabled }));

  const toggleFor = (item: ContextInventoryItem): ItemToggle | null => {
    if (!enabled) return null;
    if (item.kind === "skill") {
      const skill = skills.data?.find((row) => row.name === item.name);
      if (!skill || isRequiredCoreSkill(skill, bundled.data?.essential)) return null;
      return make(item.id, skill.enabled, () =>
        toggleSkill.mutateAsync({ name: skill.name, enabled: !skill.enabled }));
    }
    if (item.kind === "toolset") {
      const row = configurableToolset(item, toolsets.data ?? []);
      return row ? toolsetToggle(row) : null;
    }
    // MCP 的开关接口只管当前档案；真正跨档案的对话不给就地开关。
    if (item.kind === "mcp_server" && !isCrossProfile) {
      const server = servers.data?.find((row) => row.name === item.name);
      if (!server) return null;
      return make(item.id, server.enabled, async () => {
        await setMcp.mutateAsync({ name: server.name, enabled: !server.enabled });
        await reloadMcp(profile ?? activeProfile);
      });
    }
    return null;
  };

  const closedToolsets = (toolsets.data ?? [])
    .filter((row) => !row.enabled)
    .map((row) => ({ row, toggle: toolsetToggle(row) }));
  return { toggleFor, closedToolsets, error, isCrossProfile };
}
