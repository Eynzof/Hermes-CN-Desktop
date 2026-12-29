import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { deleteJSON, fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { ensureBackendCompatible, getVersionCheckState } from "@/lib/version-check";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  invalidateCommandsCatalogCache,
  invalidateCommandsCatalogForProfile,
} from "@/hooks/use-commands-catalog";
import { explicitProfile, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { hasBoundaryWhitespace } from "@/lib/skill-origin";
import {
  acquireSkillSaveSlot,
  clearSkillSaveUnverified404ByKey,
  consumeSkillSaveToken,
  currentCoreConnectionKey,
  isLatestSkillSaveSeq,
  markSkillSaveUnverified404ByKey,
  releaseSkillSaveSlot,
  resolveOwnedSkillSaveSlot,
} from "@/lib/skill-save-guard";
import {
  assertLiveSkillTargetConsistent,
  consumeSkillVerifyContext,
  SkillTargetConflictError,
  verifySkillMutationTargetSync,
  type SkillMutationVerifyContext,
} from "@/lib/skill-target-verify";
import { parseSkillHttpError } from "@/components/skills/skill-errors";
import {
  BundledSkillsStatus,
  MutationOkResponse,
  OfficialSkillInstallResponse,
  OfficialSkillsCatalogResponse,
  SkillContentResponse,
  SkillDeleteResponse,
  SkillLockResponse,
  SkillWriteResponse,
  SkillsHubSearchResponse,
  SkillsResponse,
  type BundledSkillsAction,
  type OfficialSkillItem,
  type SkillInfo,
} from "@hermes/protocol";

export const SKILLS_FOCUS_REFETCH_MIN_GAP_MS = 2_000;

export interface CopyBuiltinSkillInput {
  sourceName: string;
  name: string;
  category?: string | null;
  profile?: string;
}

export interface OfficialOfflineCatalogState {
  supported: boolean;
  skills: OfficialSkillItem[];
}

export interface InstallOfficialSkillInput {
  identifier: string;
  profile?: string;
}

export interface DeleteSkillInput {
  name: string;
  profile?: string;
}

export interface LockSkillInput {
  name: string;
  locked: boolean;
  profile?: string;
  verifyContext?: SkillMutationVerifyContext;
}

export interface UpdateSkillContentInput {
  name: string;
  content: string;
  profile?: string;
  verifyContext?: SkillMutationVerifyContext;
}

// Per-QueryClient last request start timestamps (includes mounts, manual refetches,
// focus refreshes, AND failed HTTP 500 attempts) so rapid focus bursts never bypass
// the 2,000ms throttle window.
const lastAttemptByClient = new WeakMap<QueryClient, Map<string, number>>();
const inFlightOfficialInstalls = new Map<string, Promise<OfficialSkillInstallResponse>>();

function getLastAttemptMap(qc: QueryClient): Map<string, number> {
  let map = lastAttemptByClient.get(qc);
  if (!map) {
    map = new Map();
    lastAttemptByClient.set(qc, map);
  }
  return map;
}

function recordQueryAttempt(qc: QueryClient, keySignature: string): void {
  getLastAttemptMap(qc).set(keySignature, Date.now());
}

function lastQueryActivityAt(
  qc: QueryClient,
  queryKey: QueryKey,
  keySignature: string,
): number {
  const state = qc.getQueryState(queryKey);
  const recorded = getLastAttemptMap(qc).get(keySignature) ?? 0;
  return Math.max(recorded, state?.dataUpdatedAt ?? 0, state?.errorUpdatedAt ?? 0);
}

export function isUnsupportedSkillEndpointError(error: unknown): boolean {
  return error instanceof Error && /^HTTP (404|405|501):/.test(error.message);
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

// P-215 离线官方技能库与删除接口始终显式携带 ?profile=（即使为 default），兼容多档案 multiplex 校验。
function explicitProfilePath(path: string, profile: string): string {
  const clean = explicitProfile(profile);
  return `${path}${path.includes("?") ? "&" : "?"}profile=${encodeURIComponent(clean)}`;
}

/**
 * Non-cached fresh `GET /api/skills?profile=<profile>` fetch used before
 * destructive skill deletion (P0-2) to re-verify target identity and protection
 * flags against live Core state.
 */
export async function fetchSkillsFresh(
  profile: string,
  signal?: AbortSignal,
): Promise<SkillInfo[]> {
  return fetchJSON(
    explicitProfilePath("/api/skills", profile),
    { signal },
    SkillsResponse,
  );
}

/**
 * Non-cached fresh `GET /api/skills/content?name=<name>` fetch used before
 * writing (`PUT /api/skills/content`) or locking (`PUT /api/skills/lock`) to
 * verify Core's `_find_skill` target directory matches the list item path.
 */
export async function fetchSkillContentFresh(
  name: string,
  profile: string,
  signal?: AbortSignal,
): Promise<SkillContentResponse> {
  return fetchJSON(
    withProfileQuery(`/api/skills/content?name=${encodeURIComponent(name)}`, profile),
    { signal },
    SkillContentResponse,
  );
}

/**
 * TanStack Query v5 default focusManager only listens to `visibilitychange`,
 * which does not fire on desktop window switch when the app stays visible behind
 * Finder/Terminal. Subscribe to `window` `focus` with an exact-key invalidation
 * and a shared 2,000ms attempt-based throttle so external skill edits refresh
 * cleanly without cross-key bleed or 500-retry bursts.
 */
function useFocusRefreshQuery(
  qc: QueryClient,
  queryKey: QueryKey,
  enabled = true,
): void {
  const keySignature = JSON.stringify(queryKey);
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onFocus = () => {
      const state = qc.getQueryState(queryKey);
      if (!state || state.fetchStatus === "fetching") return;
      const last = lastQueryActivityAt(qc, queryKey, keySignature);
      if (Date.now() - last < SKILLS_FOCUS_REFETCH_MIN_GAP_MS) return;
      recordQueryAttempt(qc, keySignature);
      void qc.invalidateQueries({ queryKey, exact: true, refetchType: "active" });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, keySignature, qc]);
}

function enabledSkillsSignature(skills: readonly SkillInfo[] | undefined): string {
  if (!skills?.length) return "";
  return skills
    .filter((skill) => skill.enabled)
    .map((skill) => `${skill.name}\u0001${skill.description}\u0001${skill.source_path ?? ""}`)
    .sort()
    .join("\0");
}

// profileOverride 不传（默认）= 活跃档案，行为与历史完全一致（聊天/面板等沿用）。
// 技能页传入「管理范围」即可就地查看/编辑任意档案的技能，不切换 dashboard。
export function useSkills(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  const queryKey = ["skills", eff] as const;
  const keySignature = JSON.stringify(queryKey);

  useFocusRefreshQuery(qc, queryKey, true);

  return useQuery<SkillInfo[]>({
    queryKey,
    queryFn: async ({ signal }) => {
      const requestStartedAt = Date.now();
      recordQueryAttempt(qc, keySignature);
      const prev = qc.getQueryData<SkillInfo[]>(queryKey);
      const next = await fetchJSON(
        scopedPath("/api/skills", eff, profileOverride),
        { signal },
        SkillsResponse,
      );
      if (prev !== undefined && enabledSkillsSignature(prev) !== enabledSkillsSignature(next)) {
        invalidateCommandsCatalogForProfile(eff, {
          fromSkillsSync: true,
          skillsRequestStartedAt: requestStartedAt,
        });
      }
      return next;
    },
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
    refetchOnWindowFocus: (query) => {
      if (query.state.fetchStatus === "fetching") return false;
      const last = Math.max(
        getLastAttemptMap(qc).get(keySignature) ?? 0,
        query.state.dataUpdatedAt,
        query.state.errorUpdatedAt,
      );
      return Date.now() - last >= SKILLS_FOCUS_REFETCH_MIN_GAP_MS;
    },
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
    onSuccess: () => {
      invalidateCommandsCatalogCache();
      return qc.invalidateQueries({ queryKey: ["skills"] });
    },
  });
}

async function runGuardedSkillPut<T>(
  qc: QueryClient,
  verifyContext: SkillMutationVerifyContext | undefined,
  path: string,
  body: unknown,
  parser: { parse(value: unknown): T },
): Promise<T> {
  if (!verifyContext) {
    return putJSON(path, body, parser);
  }

  // Wait out any pending /api/version check BEFORE validating so /api/version
  // network latency never creates a post-verification race window (R5 P0).
  await ensureBackendCompatible();
  assertLiveSkillTargetConsistent({ ...verifyContext, queryClient: qc });

  // Guard the microtask yield inside transport.fetchJSON's own `await ensureBackendCompatible()`:
  // abort immediately via AbortController if skills/markdown caches enter `fetching` or drift,
  // or if the runtime backend changes before fetchViaElectron invokes window.hermesDesktop.request.
  const controller = new AbortController();
  let abortConflict: SkillTargetConflictError | null = null;
  let cleaned = false;

  const checkOrAbort = () => {
    if (cleaned || controller.signal.aborted) return;
    const res = verifySkillMutationTargetSync({ ...verifyContext, queryClient: qc });
    if (!res.ok) {
      abortConflict = new SkillTargetConflictError(res.reason, res.message, res.shouldRefetch);
      controller.abort(abortConflict);
    }
  };

  const unsubCache = qc.getQueryCache().subscribe((event) => {
    const qk = event.query.queryKey;
    if (
      (qk[0] === "skills" && qk[1] === verifyContext.targetProfile) ||
      (qk[0] === "skill-markdown" &&
        qk[1] === verifyContext.targetProfile &&
        qk[2] === verifyContext.skillName)
    ) {
      checkOrAbort();
    }
  });
  const onRuntimeChanged = () => checkOrAbort();
  if (typeof window !== "undefined") {
    window.addEventListener("hermes-runtime-changed", onRuntimeChanged);
  }

  const cleanupListeners = () => {
    if (cleaned) return;
    cleaned = true;
    unsubCache();
    if (typeof window !== "undefined") {
      window.removeEventListener("hermes-runtime-changed", onRuntimeChanged);
    }
  };

  try {
    checkOrAbort();
    if (abortConflict) throw abortConflict;

    const req = fetchJSON(
      path,
      {
        method: "PUT",
        body: JSON.stringify(body),
        signal: controller.signal,
      },
      parser,
    );

    // Disarm listeners right after fetchJSON's internal `await ensureBackendCompatible()`
    // microtask has resumed and dispatched the PUT, so later unrelated focus refreshes
    // while Core is writing the file never spuriously abort a legitimate in-flight PUT.
    queueMicrotask(() => {
      if (cleaned) return;
      const kind = getVersionCheckState().kind;
      if (kind !== "ok" && kind !== "deferred") {
        void ensureBackendCompatible().then(
          () => queueMicrotask(cleanupListeners),
          () => cleanupListeners(),
        );
        return;
      }
      cleanupListeners();
    });

    return await req;
  } catch (err) {
    if (abortConflict) throw abortConflict;
    throw err;
  } finally {
    cleanupListeners();
  }
}

/** 锁定/解锁技能以防助手自动改写（Core cn.16：`PUT /api/skills/lock`）。 */
export function useLockSkill(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  return useMutation<SkillLockResponse, Error, LockSkillInput>({
    mutationFn: async (input) => {
      const { name, locked, profile } = input;
      const verifyContext = input.verifyContext ?? consumeSkillVerifyContext(input);
      const targetProfile = profile || eff;
      const wired = wireProfile(targetProfile);
      return runGuardedSkillPut(
        qc,
        verifyContext,
        withProfileQuery("/api/skills/lock", targetProfile),
        wired ? { name, locked, profile: wired } : { name, locked },
        SkillLockResponse,
      );
    },
    onSuccess: (_result, input) => {
      const targetProfile = input.profile || eff;
      return qc.invalidateQueries({ queryKey: ["skills", targetProfile], exact: true });
    },
  });
}

/** 页内保存 SKILL.md 原文（Core cn.16：`PUT /api/skills/content`）。 */
export function useUpdateSkillContent(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  return useMutation<SkillWriteResponse, Error, UpdateSkillContentInput>({
    mutationFn: async (input) => {
      const { name, content, profile } = input;
      const saveToken = consumeSkillSaveToken(input);
      const verifyContext = input.verifyContext ?? consumeSkillVerifyContext(input);
      const targetProfile = profile || eff;
      let ownedLocally = false;
      let slotKey: string;
      let seq: number;
      let token: symbol;

      if (saveToken) {
        const owned = resolveOwnedSkillSaveSlot(targetProfile, name, saveToken);
        if (!owned) {
          throw new Error("该技能上一次保存尚未完成，请等待完成后再保存。");
        }
        slotKey = owned.key;
        seq = owned.seq;
        token = saveToken;
      } else {
        const acquired = acquireSkillSaveSlot(targetProfile, name);
        if (!acquired) {
          throw new Error("该技能上一次保存尚未完成，请等待完成后再保存。");
        }
        ownedLocally = true;
        slotKey = acquired.key;
        seq = acquired.seq;
        token = acquired.token;
      }

      const wired = wireProfile(targetProfile);
      const startConnectionKey = currentCoreConnectionKey();
      try {
        const result = await runGuardedSkillPut(
          qc,
          verifyContext,
          withProfileQuery("/api/skills/content", targetProfile),
          wired ? { name, content, profile: wired } : { name, content },
          SkillWriteResponse,
        );
        clearSkillSaveUnverified404ByKey(slotKey);
        // Drop stale cache mutations if a newer save sequence superseded this one
        // or if the REST backend target changed mid-flight.
        if (
          isLatestSkillSaveSeq(slotKey, seq) &&
          currentCoreConnectionKey() === startConnectionKey
        ) {
          qc.setQueryData<SkillContentResponse | undefined>(
            ["skill-markdown", targetProfile, name],
            (prev) => (prev ? { ...prev, name, content } : prev),
          );
          invalidateCommandsCatalogForProfile(targetProfile);
          await Promise.all([
            qc.invalidateQueries({ queryKey: ["skills", targetProfile], exact: true }),
            qc.invalidateQueries({
              queryKey: ["skill-markdown", targetProfile, name],
              exact: true,
            }),
          ]);
        }
        return result;
      } catch (err) {
        // Persist 404 save-lock and invalidate the owning profile's skills cache at the
        // mutation layer so unmounting / switching away mid-PUT never loses protection (R4 P1-1).
        const { status } = parseSkillHttpError(err);
        if (status === 404) {
          const skillsState = qc.getQueryState<SkillInfo[]>(["skills", targetProfile]);
          markSkillSaveUnverified404ByKey(
            slotKey,
            skillsState?.dataUpdatedAt ?? 0,
            skillsState ? skillsState.dataUpdateCount : null,
          );
          if (currentCoreConnectionKey() === startConnectionKey) {
            void qc.invalidateQueries({ queryKey: ["skills", targetProfile], exact: true });
          }
        }
        throw err;
      } finally {
        if (ownedLocally) {
          releaseSkillSaveSlot(slotKey, token);
        }
      }
    },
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
    onSuccess: () => {
      invalidateCommandsCatalogCache();
      return qc.invalidateQueries({ queryKey: ["skills"] });
    },
  });
}

/**
 * 离线官方可选技能目录（Core P-215：`GET /api/skills/hub/official?offline_only=true&profile=<p>`）。
 * 严格只暴露 `offline_available === true` 的本地打包官方可选技能；不暴露联网 GitHub stub。
 * 旧内核（cn.16 及更早：返回 404/405/501 或条目缺失 offline_available 字段）优雅降级为 supported=false。
 */
export function useOfficialOfflineSkills(
  profileOverride?: string | null,
  options?: { enabled?: boolean },
) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = explicitProfile(profileOverride || active);
  const enabled = options?.enabled ?? true;
  const queryKey = ["skills", eff, "official-offline"] as const;
  const keySignature = JSON.stringify(queryKey);

  useFocusRefreshQuery(qc, queryKey, enabled);

  return useQuery<OfficialOfflineCatalogState>({
    queryKey,
    queryFn: async ({ signal }) => {
      recordQueryAttempt(qc, keySignature);
      try {
        const data = await fetchJSON(
          explicitProfilePath("/api/skills/hub/official?offline_only=true", eff),
          { signal },
          OfficialSkillsCatalogResponse,
        );
        // Core cn.16 already exposed GET /api/skills/hub/official without offline_available or POST .../install.
        if (
          data.skills.length > 0 &&
          data.skills.every((item) => item.offline_available === undefined)
        ) {
          return { supported: false, skills: [] };
        }
        return {
          supported: true,
          skills: data.skills.filter((item) => item.offline_available === true),
        };
      } catch (error) {
        if (isUnsupportedSkillEndpointError(error)) {
          return { supported: false, skills: [] };
        }
        throw error;
      }
    },
    enabled,
    retry: false,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
    refetchOnWindowFocus: (query) => {
      if (query.state.fetchStatus === "fetching") return false;
      const last = Math.max(
        getLastAttemptMap(qc).get(keySignature) ?? 0,
        query.state.dataUpdatedAt,
        query.state.errorUpdatedAt,
      );
      return Date.now() - last >= SKILLS_FOCUS_REFETCH_MIN_GAP_MS;
    },
  });
}

/** 零联网同步安装单个离线官方可选技能（Core P-215：`POST /api/skills/hub/official/install`）。 */
export function useInstallOfficialSkill(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = explicitProfile(profileOverride || active);
  return useMutation<OfficialSkillInstallResponse, Error, InstallOfficialSkillInput>({
    mutationFn: ({ identifier, profile }) => {
      const targetProfile = explicitProfile(profile || eff);
      const dedupeKey = `${targetProfile}::${identifier}`;
      const existing = inFlightOfficialInstalls.get(dedupeKey);
      if (existing) return existing;
      const req = postJSON(
        explicitProfilePath("/api/skills/hub/official/install", targetProfile),
        { identifier, profile: targetProfile },
        OfficialSkillInstallResponse,
      ).finally(() => {
        inFlightOfficialInstalls.delete(dedupeKey);
      });
      inFlightOfficialInstalls.set(dedupeKey, req);
      return req;
    },
    onSuccess: () => {
      invalidateCommandsCatalogCache();
      return qc.invalidateQueries({ queryKey: ["skills"] });
    },
  });
}

/** 安全删除用户自建或 Hub 安装的技能（Core P-215：`DELETE /api/skills?name=&profile=`）。 */
export function useDeleteSkill(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = explicitProfile(profileOverride || active);
  return useMutation<SkillDeleteResponse, Error, DeleteSkillInput>({
    mutationFn: ({ name, profile }) => {
      if (hasBoundaryWhitespace(name)) {
        return Promise.reject(
          new Error("技能名称包含首尾空格，为避免误删同名技能已拒绝发送删除请求。"),
        );
      }
      const targetProfile = explicitProfile(profile || eff);
      return deleteJSON(
        explicitProfilePath(`/api/skills?name=${encodeURIComponent(name)}`, targetProfile),
        undefined,
        SkillDeleteResponse,
      );
    },
    onSuccess: (_result, input) => {
      const targetProfile = explicitProfile(input.profile || eff);
      invalidateCommandsCatalogCache();
      return Promise.all([
        qc.invalidateQueries({ queryKey: ["skills"] }),
        qc.invalidateQueries({ queryKey: ["skill-markdown", targetProfile, input.name] }),
      ]);
    },
  });
}

export function useCopyBuiltinSkill(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const effectiveProfile = profileOverride || active;
  return useMutation({
    mutationFn: async ({ sourceName, name, category, profile }: CopyBuiltinSkillInput) => {
      const targetProfile = profile || effectiveProfile;
      const source = await fetchJSON(
        withProfileQuery(`/api/skills/content?name=${encodeURIComponent(sourceName)}`, targetProfile),
        undefined,
        SkillContentResponse,
      );
      const wired = wireProfile(targetProfile);
      return postJSON(
        withProfileQuery("/api/skills", targetProfile),
        {
          name,
          content: replaceSkillFrontmatterName(source.content, name),
          category: category || undefined,
          profile: wired || undefined,
        },
        SkillWriteResponse,
      );
    },
    onSuccess: (_result, input) => {
      const targetProfile = input.profile || effectiveProfile;
      invalidateCommandsCatalogForProfile(targetProfile);
      return Promise.all([
        qc.invalidateQueries({ queryKey: ["skills", targetProfile], exact: true }),
        qc.invalidateQueries({
          queryKey: ["skill-markdown", targetProfile, input.name],
          exact: true,
        }),
      ]);
    },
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
