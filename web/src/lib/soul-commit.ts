// 把内容写入某个档案的 SOUL.md，并把前后内容记进版本历史。
// 所有写 SOUL.md 的入口（人格页保存、人格市场应用、切换预设、恢复版本、
// 档案页的 SOUL.md 对话框）都走这里，保证「覆盖前的内容一定留了底」。

import { MutationOkResponse, ProfileSoulResponse } from "@hermes/protocol";
import { fetchJSON, putJSON } from "@/lib/transport";
import { hashSoul, soulStoreFor, type SoulStore, type SoulVersionSource } from "@/lib/soul-store";
import { recordFeatureUsed } from "@/lib/telemetry-features";

export function soulApiPath(profile: string): string {
  return `/api/profiles/${encodeURIComponent(profile)}/soul`;
}

export interface SoulApi {
  read(profile: string): Promise<ProfileSoulResponse>;
  write(profile: string, content: string): Promise<void>;
}

export const defaultSoulApi: SoulApi = {
  read: (profile) => fetchJSON(soulApiPath(profile), {}, ProfileSoulResponse),
  write: async (profile, content) => {
    await putJSON(soulApiPath(profile), { content }, MutationOkResponse);
  },
};

export interface WriteSoulInput {
  profile: string;
  content: string;
  source: SoulVersionSource;
  note?: string;
  /**
   * 编辑器所基于的 SOUL.md 哈希。传了就先读一次最新内容核对，
   * 对不上说明期间被外部改过，不写入、返回 conflict。
   */
  expectedHash?: string;
}

export type WriteSoulResult =
  | { status: "saved"; content: string; historyError?: string }
  | { status: "conflict"; current: ProfileSoulResponse };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function writeSoulWithHistory(
  input: WriteSoulInput,
  deps: { api?: SoulApi; store?: SoulStore } = {},
): Promise<WriteSoulResult> {
  const api = deps.api ?? defaultSoulApi;
  const store = deps.store ?? soulStoreFor(input.profile);

  const current = await api.read(input.profile);
  if (input.expectedHash !== undefined && hashSoul(current.exists ? current.content : "") !== input.expectedHash) {
    return { status: "conflict", current };
  }

  // 版本记录失败不阻止保存（比如磁盘只读），但会如实告诉用户。
  let historyError: string | undefined;
  try {
    await store.preserveBeforeWrite(current.content, current.exists);
  } catch (error) {
    historyError = message(error);
  }

  await api.write(input.profile, input.content);
  recordFeatureUsed("soul_persona");

  try {
    await store.recordWrite(input.content, input.source, input.note);
  } catch (error) {
    historyError ??= message(error);
  }
  return { status: "saved", content: input.content, historyError };
}
