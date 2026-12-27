import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { wireProfile, withProfileQuery } from "@/lib/session-profile";
import {
  BundledSkillsStatus,
  MutationOkResponse,
  SkillContentResponse,
  SkillWriteResponse,
  SkillsHubSearchResponse,
  SkillsResponse,
  type BundledSkillsAction,
  type SkillInfo,
} from "@hermes/protocol";

export interface CopyBuiltinSkillInput {
  sourceName: string;
  name: string;
  category?: string | null;
}

export function replaceSkillFrontmatterName(content: string, name: string): string {
  const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = bom ? content.slice(1) : content;
  if (!source.startsWith("---")) {
    throw new Error("源技能缺少 YAML frontmatter");
  }
  const closing = source.slice(3).match(/\r?\n---(?:\r?\n|$)/);
  if (!closing || closing.index === undefined) {
    throw new Error("源技能的 YAML frontmatter 没有闭合");
  }
  const frontmatterEnd = 3 + closing.index;
  const frontmatter = source.slice(0, frontmatterEnd);
  if (!/^\s*name\s*:/m.test(frontmatter)) {
    throw new Error("源技能的 frontmatter 缺少 name 字段");
  }
  const renamed = frontmatter.replace(/^([ \t]*name[ \t]*:).*$/m, `$1 ${name}`);
  return `${bom}${renamed}${source.slice(frontmatterEnd)}`;
}

// 给路径追加 ?profile=（管理范围 scope）；显式路由（多档案网关/Webapp）下总是携带有效档案归属。
function scopedPath(path: string, effectiveProfile: string, override?: string | null): string {
  return withProfileQuery(path, override || effectiveProfile);
}

// profileOverride 不传（默认）= 活跃档案，行为与历史完全一致（聊天/面板等沿用）。
// 技能页传入「管理范围」即可就地查看/编辑任意档案的技能，不切换 dashboard。
export function useSkills(profileOverride?: string | null) {
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  return useQuery<SkillInfo[]>({
    queryKey: ["skills", eff],
    queryFn: ({ signal }) =>
      fetchJSON(scopedPath("/api/skills", eff, profileOverride), { signal }, SkillsResponse),
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useToggleSkill(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  return useMutation({
    mutationFn: (vars: { name: string; enabled: boolean }) => {
      const wired = wireProfile(eff);
      return putJSON(
        withProfileQuery("/api/skills/toggle", eff),
        wired ? { ...vars, profile: wired } : vars,
        MutationOkResponse,
      );
    },
    // 失效所有档案的 skills query（含 scoped 与活跃），两边都会重新拉。
    onSuccess: () => qc.invalidateQueries({ queryKey: ["skills"] }),
  });
}

/** 内置技能总开关的状态。旧内核没有这个接口，返回 null，界面就不显示批量按钮。 */
export function useBundledSkills(profileOverride?: string | null) {
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  return useQuery<BundledSkillsStatus | null>({
    queryKey: ["skills", eff, "bundled"],
    queryFn: async ({ signal }) => {
      try {
        return await fetchJSON(
          scopedPath("/api/skills/bundled", eff, profileOverride),
          { signal },
          BundledSkillsStatus,
        );
      } catch (error) {
        if (error instanceof Error && /^HTTP (404|405):/.test(error.message)) return null;
        throw error;
      }
    },
    retry: false,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

/** 一次写完配置：全部关闭 / 恢复 / 全部开启，或整组（names）开关。 */
export function useSwitchBundledSkills(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  return useMutation<BundledSkillsStatus, Error, { action: BundledSkillsAction; names?: string[] }>({
    mutationFn: (vars) => {
      const wired = wireProfile(eff);
      return putJSON(
        withProfileQuery("/api/skills/bundled", eff),
        wired ? { ...vars, profile: wired } : vars,
        BundledSkillsStatus,
      );
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["skills"] }),
  });
}

export function useCopyBuiltinSkill(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const effectiveProfile = profileOverride || active;
  return useMutation({
    mutationFn: async ({ sourceName, name, category }: CopyBuiltinSkillInput) => {
      const source = await fetchJSON(
        scopedPath(`/api/skills/content?name=${encodeURIComponent(sourceName)}`, effectiveProfile, profileOverride),
        undefined,
        SkillContentResponse,
      );
      const wired = wireProfile(effectiveProfile);
      return postJSON(
        withProfileQuery("/api/skills", effectiveProfile),
        {
          name,
          content: replaceSkillFrontmatterName(source.content, name),
          category: category || undefined,
          profile: wired || undefined,
        },
        SkillWriteResponse,
      );
    },
    onSuccess: (_result, input) => Promise.all([
      qc.invalidateQueries({ queryKey: ["skills", effectiveProfile] }),
      qc.invalidateQueries({ queryKey: ["skill-markdown", effectiveProfile, input.name] }),
    ]),
  });
}


export interface SkillsHubSearchInput {
  q: string;
  source?: string;
  limit?: number;
  profile?: string;
}

// 技能 hub 搜索（profile builder 的「从 hub 添加」）。按需触发，故用 mutation。
export function useSkillsHubSearch() {
  return useMutation<SkillsHubSearchResponse, Error, SkillsHubSearchInput>({
    mutationFn: ({ q, source = "all", limit = 20, profile }) => {
      const params = new URLSearchParams({ q, source, limit: String(limit) });
      if (profile) params.set("profile", profile);
      return fetchJSON(
        `/api/skills/hub/search?${params.toString()}`,
        undefined,
        SkillsHubSearchResponse,
      );
    },
  });
}

export function useSkillMarkdown(
  name: string | null | undefined,
  profileOverride?: string | null,
) {
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  return useQuery({
    queryKey: ["skill-markdown", eff, name],
    queryFn: ({ signal }) => {
      if (!name) throw new Error("缺少技能名称");
      const path = scopedPath(
        `/api/skills/content?name=${encodeURIComponent(name)}`,
        eff,
        profileOverride,
      );
      return fetchJSON(path, { signal }, SkillContentResponse);
    },
    enabled: Boolean(name),
    staleTime: 30_000,
  });
}
