import { useContext, useMemo } from "react";
import { QueryClient, QueryClientContext, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import { ProfileCreateResponse } from "@hermes/protocol";
import { useGateway } from "@/hooks/use-gateway";
import { activeSessionIdAtom } from "@/stores/ui";
import { postJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { groupGatewayPhaseKey } from "@/lib/group-chat/gateway-phase-key";
import { rememberSessionProfiles, sessionRoute } from "@/lib/session-profile";
import {
  provisionDefaultChiefOfStaff,
  type ProvisionChiefOfStaffResult,
} from "@/lib/bots/default-chief-of-staff";
import {
  BOT_CHAT_TITLE,
  BotMetaConflictError,
  botMetaOf,
  fetchAgentAvatar,
  fetchRoster,
  rememberAgentCanonicalSession,
  toAgents,
  writeAgentAvatar,
  writeAgentDescription,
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
  // 第一个智能体出现后网关就要起来、接管群：群聊页马上知道「启动中」，这时先不让发。
  void queryClient.invalidateQueries({ queryKey: groupGatewayPhaseKey });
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

      // 命中名册缓存里的常驻对话时立即跳转（0ms 阻塞），后台静默校准名册，
      // 若常驻对话因压缩轮换了新 tip，则用 replace 无感切过去。
      const cachedRoster = queryClient.getQueryData<RosterProfile[]>(agentRosterKey);
      const cachedProfile = cachedRoster?.find((row) => row.name === name);
      if (cachedProfile?.canonical) {
        const initialResolvedId = cachedProfile.canonical.resolvedId;
        rememberAgentCanonicalSession(name, initialResolvedId);
        rememberSessionProfiles([
          [cachedProfile.canonical.id, name],
          [initialResolvedId, name],
        ]);
        const immediateRoute = sessionRoute(initialResolvedId, name);
        void freshRoster(queryClient)
          .then((latestRoster) => {
            const latestProfile = latestRoster.find((row) => row.name === name);
            const latestId = latestProfile?.canonical?.resolvedId;
            if (!latestProfile?.canonical || !latestId || latestId === initialResolvedId) return;
            rememberAgentCanonicalSession(name, latestId);
            rememberSessionProfiles([
              [latestProfile.canonical.id, name],
              [latestId, name],
            ]);
            navigate(sessionRoute(latestId, name), { replace: true });
          })
          .catch(() => undefined);
        return Promise.resolve(immediateRoute);
      }

      const run = (async () => {
        const roster = await freshRoster(queryClient);
        const profile = roster.find((row) => row.name === name);
        if (!profile) throw new Error("找不到这个智能体，可能已经被删除了");
        if (profile.canonical) {
          rememberAgentCanonicalSession(name, profile.canonical.resolvedId);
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
        rememberAgentCanonicalSession(name, sessionId);
        // 新建的会话要等第一条消息才落库；现在就把标题写进去，名册马上能认出它，不会再建第二个。
        await setSessionTitle(sessionId, BOT_CHAT_TITLE).catch(() => undefined);
        invalidateRoster(queryClient);
        return sessionRoute(sessionId, name);
      })();
      opening.set(name, run);
      return run.finally(() => opening.delete(name));
    },
    onSuccess: (route) => {
      recordFeatureUsed("agents_multi");
      navigate(route);
    },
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
      recordFeatureUsed("agents_multi");
      return input.name;
    },
    onSettled: () => invalidateRoster(queryClient),
  });
}

export const agentAvatarKey = (name: string) => ["agents", "avatar", name] as const;

export interface EditAgentInput {
  name: string;
  /** 要改的标记字段（头衔、挑的团子）；值是 undefined 的字段会被去掉。不改就不传。 */
  meta?: Partial<BotMeta>;
  /** 新简介；不改就不传。 */
  description?: string;
  /** 新头像（data URL）；null 是去掉头像；不改就不传。 */
  avatar?: string | null;
}

/**
 * 编辑智能体：头衔和挑的团子写进智能体标记，简介写进档案，头像另存。三样分开写，
 * 只写改过的；哪一样没写成就说哪一样，前面写成的不回滚。
 */
export function useEditAgent() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, EditAgentInput>({
    mutationFn: async ({ name, meta, description, avatar }) => {
      const step = async (what: string, run: () => Promise<void>) => {
        try {
          await run();
        } catch (error) {
          const reason = error instanceof Error && error.message ? error.message : "没有成功";
          throw new Error(`${what}没保存：${reason}`);
        }
      };
      if (meta) await step("头衔和头像", () => updateAgentMeta(queryClient, name, meta));
      if (description !== undefined) await step("简介", () => writeAgentDescription(name, description));
      if (avatar !== undefined) {
        await step("头像", () => writeAgentAvatar(name, avatar));
        // 马上换掉缓存里的图；去掉头像时把旧图清掉，免得名册刷新前还显示旧的。
        if (avatar === null) queryClient.removeQueries({ queryKey: agentAvatarKey(name) });
        else queryClient.setQueryData(agentAvatarKey(name), avatar);
      }
    },
    onSettled: () => invalidateRoster(queryClient),
  });
}

const FALLBACK_AVATAR_QUERY_CLIENT = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

/** 上传过头像的智能体，取它的头像图片。无 QueryClientProvider 时安全降级。 */
export function useAgentAvatar(agent: Pick<Agent, "name" | "hasAvatar"> | null | undefined) {
  const qc = useContext(QueryClientContext);
  return useQuery<string | null>(
    {
      queryKey: agentAvatarKey(agent?.name ?? ""),
      queryFn: () => fetchAgentAvatar(agent!.name),
      enabled: Boolean(qc && agent?.hasAvatar),
      staleTime: 5 * 60_000,
      retry: false,
    },
    qc ?? FALLBACK_AVATAR_QUERY_CLIENT,
  );
}

/** 一键启用内置「幕僚长」长期助理，并直接进入其常驻对话。 */
export function useProvisionChiefOfStaff() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const { createSession, setSessionTitle } = useGateway();

  return useMutation<ProvisionChiefOfStaffResult, Error, { title?: string } | void>({
    mutationFn: (input) =>
      provisionDefaultChiefOfStaff({
        title: input && typeof input === "object" ? input.title : undefined,
        source: "manual",
        sessionCreator: { createSession, setSessionTitle },
        queryClient,
      }),
    onSuccess: (result) => {
      if (
        (result.status === "created" || result.status === "existing_preserved") &&
        result.route
      ) {
        recordFeatureUsed("agents_multi");
        if (result.sessionId) setActiveSessionId(result.sessionId);
        navigate(result.route);
      }
    },
  });
}
