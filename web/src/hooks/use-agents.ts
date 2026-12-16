import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ProfileCreateResponse } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import { postJSON } from "@/lib/transport";
import { rememberSessionProfiles, sessionRoute } from "@/lib/session-profile";
import {
  BOT_CHAT_TITLE,
  BotMetaConflictError,
  botMetaOf,
  fetchAgentAvatar,
  fetchRoster,
  toAgents,
  writeBotMeta,
  type Agent,
  type BotMeta,
  type RosterProfile,
} from "@/lib/bots/roster";

export const agentRosterKey = ["agents", "roster"] as const;

/** 档案名册（含不是智能体的档案）。常驻对话的预览靠轮询更新。 */
export function useAgentRoster() {
  return useQuery<RosterProfile[]>({
    queryKey: agentRosterKey,
    queryFn: fetchRoster,
    staleTime: 5_000,
    // 有智能体时常驻对话的预览要跟着动；没有时只是偶尔看看有没有新加的。
    refetchInterval: (query) => (toAgents(query.state.data ?? []).length > 0 ? 15_000 : 60_000),
    retry: 1,
  });
}

export interface AgentsView {
  /** 名册里所有档案。 */
  profiles: RosterProfile[];
  /** 智能体，按最近活动排序，含隐藏的。 */
  agents: Agent[];
  visible: Agent[];
  hidden: Agent[];
  /** 还不是智能体的档案。 */
  others: RosterProfile[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

export function useAgents(): AgentsView {
  const roster = useAgentRoster();
  const { data, isLoading, isError, error, refetch } = roster;
  return useMemo(() => {
    const profiles = data ?? [];
    const agents = toAgents(profiles);
    return {
      profiles,
      agents,
      visible: agents.filter((agent) => !agent.hidden),
      hidden: agents.filter((agent) => agent.hidden),
      others: profiles.filter((profile) => !botMetaOf(profile)),
      isLoading,
      isError,
      error,
      refetch: () => void refetch(),
    };
  }, [data, error, isError, isLoading, refetch]);
}

function freshRoster(queryClient: QueryClient): Promise<RosterProfile[]> {
  return queryClient.fetchQuery({ queryKey: agentRosterKey, queryFn: fetchRoster, staleTime: 0 });
}

function invalidateRoster(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: agentRosterKey });
  void queryClient.invalidateQueries({ queryKey: ["profiles"] });
}

/** 同一个智能体的常驻对话只建一次：连点两下也只发一次。 */
const opening = new Map<string, Promise<string>>();

/**
 * 打开智能体的常驻对话：有就打开（压缩过的打开最新一段），没有就建一个，标题写成 `Bot Chat`。
 * 每次先重新拉一次名册，避免按旧名册又建一个。
 */
export function useOpenAgentChat() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { createSession, setSessionTitle } = useGateway();

  return useMutation<string, Error, string>({
    mutationFn: (name: string) => {
      const pending = opening.get(name);
      if (pending) return pending;
      const run = (async () => {
        const roster = await freshRoster(queryClient);
        const profile = roster.find((row) => row.name === name);
        if (!profile) throw new Error("找不到这个智能体，可能已经被删除了");
        if (profile.canonical) {
          rememberSessionProfiles([
            [profile.canonical.id, name],
            [profile.canonical.resolvedId, name],
          ]);
          return sessionRoute(profile.canonical.resolvedId, name);
        }
        const sessionId = await createSession({
          profile: name,
          title: BOT_CHAT_TITLE,
          hidden: true,
          followProfileConfig: true,
        });
        // 新建的会话要等第一条消息才落库；现在就把标题写进去，名册马上能认出它，不会再建第二个。
        await setSessionTitle(sessionId, BOT_CHAT_TITLE).catch(() => undefined);
        invalidateRoster(queryClient);
        return sessionRoute(sessionId, name);
      })();
      opening.set(name, run);
      return run.finally(() => opening.delete(name));
    },
    onSuccess: (route) => navigate(route),
  });
}

/**
 * 改智能体的设置（头衔、隐藏等）。`patch` 为 null 是把档案移出名册（档案本身不动）。
 * 被别处同时改了就按最新的再合并一次。
 */
export async function updateAgentMeta(
  queryClient: QueryClient,
  name: string,
  patch: Partial<BotMeta> | null,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const roster = await freshRoster(queryClient);
    const profile = roster.find((row) => row.name === name);
    if (!profile) throw new Error("找不到这个档案，可能已经被删除了");
    const current = botMetaOf(profile);
    const next = patch === null ? null : { ...(current ?? { created: Date.now() }), ...patch };
    try {
      await writeBotMeta(profile, next);
      return;
    } catch (error) {
      if (!(error instanceof BotMetaConflictError) || attempt > 0) throw error;
    }
  }
}

export function useUpdateAgent() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, { name: string; patch: Partial<BotMeta> | null }>({
    mutationFn: ({ name, patch }) => updateAgentMeta(queryClient, name, patch),
    onSettled: () => invalidateRoster(queryClient),
  });
}

export interface CreateAgentInput {
  name: string;
  title: string;
  description: string;
  /** 从哪个档案复制配置、技能和人设；空是全新的。 */
  cloneFrom: string;
  provider?: string;
  model?: string;
}

/** 新建智能体：建档案，再写上智能体标记。 */
export function useCreateAgent() {
  const queryClient = useQueryClient();
  return useMutation<string, Error, CreateAgentInput>({
    mutationFn: async (input) => {
      const created = await postJSON(
        "/api/profiles",
        {
          name: input.name,
          ...(input.description.trim() ? { description: input.description.trim() } : {}),
          ...(input.cloneFrom ? { clone_from: input.cloneFrom } : {}),
          ...(input.provider && input.model ? { provider: input.provider, model: input.model } : {}),
        },
        ProfileCreateResponse,
      );
      if (!created.ok) throw new Error("没能建立档案");
      // 从别的智能体复制时会带上它的标记，这里按新名字重新写。
      const title = input.title.trim();
      await updateAgentMeta(queryClient, input.name, {
        ...(title ? { title } : { title: undefined }),
        hidden: false,
        created: Date.now(),
      });
      return input.name;
    },
    onSettled: () => invalidateRoster(queryClient),
  });
}

/** 上传过头像的智能体，取它的头像图片。 */
export function useAgentAvatar(agent: Pick<Agent, "name" | "hasAvatar"> | null | undefined) {
  return useQuery<string | null>({
    queryKey: ["agents", "avatar", agent?.name ?? ""],
    queryFn: () => fetchAgentAvatar(agent!.name),
    enabled: !!agent?.hasAvatar,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
