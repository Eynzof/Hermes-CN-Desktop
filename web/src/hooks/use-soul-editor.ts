import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProfileSoulResponse } from "@hermes/protocol";
import { useSoul } from "@/hooks/use-soul";
import { registerDraftFlusher, trackDraftWrite } from "@/lib/exit-flush-host";
import { writeSoulWithHistory } from "@/lib/soul-commit";
import {
  hashSoul,
  soulStoreFor,
  type SoulDraft,
  type SoulPresetOrigin,
  type SoulStoreIndex,
  type SoulVersionSource,
} from "@/lib/soul-store";

export interface SoulNotice {
  tone: "ok" | "info" | "warn" | "error";
  text: string;
}

interface Baseline {
  content: string;
  hash: string;
}

/** 编辑器在磁盘外的内容变化时多久重新拉一次 SOUL.md。 */
export const SOUL_EXTERNAL_POLL_MS = 15_000;
const DRAFT_DEBOUNCE_MS = 500;

export const SAVED_NOTICE = "已保存。之后新开的对话会使用这份人格。";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function serverText(data: ProfileSoulResponse): string {
  return data.exists ? data.content : "";
}

function baselineFromData(data: ProfileSoulResponse | undefined): Baseline | null {
  if (!data) return null;
  const content = serverText(data);
  return { content, hash: hashSoul(content) };
}

export function soulStoreQueryKey(profile: string) {
  return ["soul-store", profile] as const;
}

export function useSoulStoreIndex(profile: string) {
  return useQuery<SoulStoreIndex>({
    queryKey: soulStoreQueryKey(profile),
    queryFn: () => soulStoreFor(profile).loadIndex(),
    staleTime: 0,
  });
}

/**
 * 人格页的全部编辑状态：基线（编辑器所基于的 SOUL.md）、草稿、外部修改冲突、
 * 保存 / 应用 / 预设操作。放在路由层，切换「人格市场 / Hermes 人格」标签时不丢状态。
 */
export function useSoulEditor(profile: string, options: { saveSource?: SoulVersionSource } = {}) {
  const saveSource = options.saveSource ?? "manual";
  const qc = useQueryClient();
  const soulQuery = useSoul({ profile, pollMs: SOUL_EXTERNAL_POLL_MS });
  const indexQuery = useSoulStoreIndex(profile);
  const store = useMemo(() => soulStoreFor(profile), [profile]);

  const initialBaseline = baselineFromData(soulQuery.data);
  const [baseline, setBaselineState] = useState<Baseline | null>(() => initialBaseline);
  const [text, setTextState] = useState<string>(() => initialBaseline?.content ?? "");
  const [pendingDraft, setPendingDraft] = useState<SoulDraft | null>(null);
  const [conflict, setConflict] = useState<ProfileSoulResponse | null>(null);
  const [notice, setNotice] = useState<SoulNotice | null>(null);
  const [busy, setBusy] = useState<null | "save" | "apply">(null);

  const baselineRef = useRef<Baseline | null>(baseline);
  const textRef = useRef<string>(text);
  const pendingDraftRef = useRef<SoulDraft | null>(null);
  const loadedFor = useRef<string | null>(initialBaseline ? profile : null);
  const hydratedStoreFor = useRef<string | null>(null);
  const draftWritten = useRef(false);

  const setBaseline = useCallback((next: Baseline | null) => {
    baselineRef.current = next;
    setBaselineState(next);
  }, []);
  const setText = useCallback((next: string) => {
    textRef.current = next;
    setTextState(next);
  }, []);
  pendingDraftRef.current = pendingDraft;

  const refreshIndex = useCallback(() => {
    void qc.invalidateQueries({ queryKey: soulStoreQueryKey(profile) });
  }, [qc, profile]);

  const flushDraft = useCallback(
    (target = store) => {
      const base = baselineRef.current;
      if (!base || pendingDraftRef.current || loadedFor.current !== target.profile) return;
      const current = textRef.current;
      if (current !== base.content) {
        draftWritten.current = true;
        return trackDraftWrite(target.writeDraft({ content: current, baseHash: base.hash, updatedAt: Date.now() }));
      } else if (draftWritten.current) {
        draftWritten.current = false;
        return trackDraftWrite(target.clearDraft());
      }
    },
    [store],
  );

  useEffect(() => registerDraftFlusher(flushDraft), [flushDraft]);

  // 切换档案：先把旧档案的草稿落盘，再清空状态，等新档案的数据到了重新初始化。
  useEffect(() => {
    return () => {
      flushDraft(store);
      loadedFor.current = null;
      hydratedStoreFor.current = null;
      draftWritten.current = false;
      baselineRef.current = null;
      textRef.current = "";
      setBaselineState(null);
      setTextState("");
      setPendingDraft(null);
      setConflict(null);
      setNotice(null);
    };
  }, [store, flushDraft]);

  const data = soulQuery.data;

  useEffect(() => {
    if (!data) return;
    const content = serverText(data);
    const hash = hashSoul(content);

    // 首次载入（或切换档案后）：确保基线已建立，并检查外部修改和遗留草稿。
    if (hydratedStoreFor.current !== profile) {
      hydratedStoreFor.current = profile;
      if (loadedFor.current !== profile) {
        loadedFor.current = profile;
        setBaseline({ content, hash });
        setText(content);
      } else if (baselineRef.current && baselineRef.current.hash !== hash) {
        if (textRef.current === baselineRef.current.content) {
          setBaseline({ content, hash });
          setText(content);
        } else {
          setConflict(data);
        }
      }
      void (async () => {
        try {
          if (await store.noteServerContent(content, data.exists)) {
            refreshIndex();
            if (loadedFor.current === profile) {
              setNotice({ tone: "info", text: "SOUL.md 在桌面端之外被改过，改动后的内容已记入历史版本。" });
            }
          }
        } catch {
          // 历史记录读不到时不影响编辑。
        }
        try {
          const draft = await store.readDraft();
          if (loadedFor.current !== profile || !draft) return;
          draftWritten.current = true;
          if (draft.content !== textRef.current && draft.content !== content) setPendingDraft(draft);
          else {
            draftWritten.current = false;
            await trackDraftWrite(store.clearDraft());
          }
        } catch {
          // 同上。
        }
      })();
      return;
    }

    // 之后的重新拉取：内容和基线对不上 = 外部修改。
    const base = baselineRef.current;
    if (!base || hash === base.hash) return;
    void store
      .noteServerContent(content, data.exists)
      .then((changed) => changed && refreshIndex())
      .catch(() => undefined);
    if (textRef.current === base.content && !pendingDraftRef.current) {
      setBaseline({ content, hash });
      setText(content);
      setConflict(null);
      setNotice({ tone: "info", text: "SOUL.md 在外部被更新，已载入最新内容。之前的内容可以在历史版本里找回。" });
    } else {
      setConflict(data);
    }
  }, [data, profile, store, refreshIndex, setBaseline, setText]);

  // 草稿自动保存（防抖）。有待处理的旧草稿时暂停，避免把它覆盖掉。
  useEffect(() => {
    if (!baseline || pendingDraft) return;
    const timer = window.setTimeout(() => flushDraft(), DRAFT_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text, baseline, pendingDraft, flushDraft]);

  const dirty = baseline !== null && text !== baseline.content;

  // 关窗口 / 刷新：先落草稿，浏览器环境下再弹出离开确认。
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      flushDraft();
      const base = baselineRef.current;
      if (base && textRef.current !== base.content) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [flushDraft]);

  const afterWrite = useCallback(
    (content: string, historyError: string | undefined, okText: string) => {
      setBaseline({ content, hash: hashSoul(content) });
      setConflict(null);
      if (textRef.current === content) {
        draftWritten.current = false;
        void trackDraftWrite(store.clearDraft()).catch(() => undefined);
      }
      qc.setQueryData<ProfileSoulResponse>(["soul", profile], { content, exists: true });
      refreshIndex();
      setNotice(
        historyError
          ? { tone: "warn", text: `已保存，但这次没能记入历史版本：${historyError}` }
          : { tone: "ok", text: okText },
      );
    },
    [qc, profile, refreshIndex, setBaseline, store],
  );

  const save = useCallback(
    async (note?: string): Promise<"saved" | "conflict" | "error" | "skipped"> => {
      const base = baselineRef.current;
      if (!base || busy || conflict || pendingDraftRef.current) return "skipped";
      const content = textRef.current;
      if (content === base.content) return "skipped";
      setBusy("save");
      try {
        const result = await writeSoulWithHistory({
          profile,
          content,
          source: saveSource,
          note,
          expectedHash: base.hash,
        });
        if (result.status === "conflict") {
          setConflict(result.current);
          void store
            .noteServerContent(serverText(result.current), result.current.exists)
            .then((changed) => changed && refreshIndex())
            .catch(() => undefined);
          return "conflict";
        }
        afterWrite(content, result.historyError, SAVED_NOTICE);
        return "saved";
      } catch (error) {
        setNotice({ tone: "error", text: `保存失败：${errorText(error)}` });
        return "error";
      } finally {
        setBusy(null);
      }
    },
    [afterWrite, busy, conflict, profile, refreshIndex, saveSource, store],
  );

  /** 用一份完整内容替换 SOUL.md（市场应用 / 切换预设 / 恢复版本）。调用方负责确认。 */
  const applyContent = useCallback(
    async (content: string, source: SoulVersionSource, note: string, okText: string): Promise<boolean> => {
      if (busy) return false;
      setBusy("apply");
      try {
        const result = await writeSoulWithHistory({ profile, content, source, note });
        if (result.status !== "saved") return false;
        setText(content);
        afterWrite(content, result.historyError, okText);
        return true;
      } catch (error) {
        setNotice({ tone: "error", text: `写入 SOUL.md 失败：${errorText(error)}` });
        throw error;
      } finally {
        setBusy(null);
      }
    },
    [afterWrite, busy, profile, setText],
  );

  const restoreDraft = useCallback(() => {
    const draft = pendingDraftRef.current;
    if (!draft) return;
    draftWritten.current = true;
    pendingDraftRef.current = null;
    setPendingDraft(null);
    setText(draft.content);
    setNotice(null);
  }, [setText]);

  const discardDraft = useCallback(() => {
    pendingDraftRef.current = null;
    setPendingDraft(null);
    draftWritten.current = false;
    void trackDraftWrite(store.clearDraft()).catch(() => undefined);
  }, [store]);

  /** 外部修改冲突：theirs = 载入外部版本，放弃编辑器里的改动；mine = 保留我的改动，之后保存会覆盖。 */
  const resolveConflict = useCallback(
    (choice: "theirs" | "mine") => {
      if (!conflict) return;
      const content = serverText(conflict);
      setBaseline({ content, hash: hashSoul(content) });
      if (choice === "theirs") setText(content);
      setConflict(null);
      setNotice(
        choice === "theirs"
          ? { tone: "info", text: "已载入外部版本。" }
          : { tone: "info", text: "已保留你的改动，保存时会覆盖外部版本（外部版本已记入历史）。" },
      );
    },
    [conflict, setBaseline, setText],
  );

  const revert = useCallback(() => {
    const base = baselineRef.current;
    if (base) setText(base.content);
  }, [setText]);

  const createPreset = useCallback(
    async (name: string, content: string, origin?: SoulPresetOrigin) => {
      const meta = await store.createPreset({ name, content, origin });
      refreshIndex();
      setNotice({ tone: "ok", text: `已存为预设「${meta.name}」。` });
      return meta;
    },
    [refreshIndex, store],
  );

  const presetAction = useCallback(
    async <T,>(task: () => Promise<T>, okText?: string): Promise<T | undefined> => {
      try {
        const result = await task();
        refreshIndex();
        if (okText) setNotice({ tone: "ok", text: okText });
        return result;
      } catch (error) {
        setNotice({ tone: "error", text: errorText(error) });
        return undefined;
      }
    },
    [refreshIndex],
  );

  return {
    profile,
    store,
    soulQuery,
    indexQuery,
    index: indexQuery.data,
    exists: data?.exists ?? false,
    ready: baseline !== null,
    baseline,
    text,
    setText,
    dirty,
    pendingDraft,
    conflict,
    notice,
    setNotice,
    busy,
    save,
    applyContent,
    restoreDraft,
    discardDraft,
    resolveConflict,
    revert,
    createPreset,
    presetAction,
  };
}

export type SoulEditor = ReturnType<typeof useSoulEditor>;
