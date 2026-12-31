import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useSetAtom, useStore } from "jotai";
import { useSearchParams } from "react-router-dom";
import {
  AiMemoryIcon,
  ChatDeleteIcon,
  CtrlPlusIcon,
  ImRefreshIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  DEFAULT_MEMORY_CHAR_LIMIT,
  DEFAULT_USER_CHAR_LIMIT,
  MAX_MEMORY_CHAR_LIMIT,
  MAX_USER_CHAR_LIMIT,
  MIN_MEMORY_CHAR_LIMIT,
  MIN_USER_CHAR_LIMIT,
  type MemoryCharLimitsPatch,
  useAddMemoryEntry,
  useMemory,
  useRemoveMemoryEntry,
  useRemoteMemorySummary,
  useSaveMemoryCharLimits,
  useSaveUserProfile,
  useUpdateMemoryEntry,
} from "@/hooks/use-memory";
import hub from "@/components/settings/capability-hub.module.css";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { Alert, Button, Input, LoadingState } from "@hermes/shared-ui";
import { MemoryBridgeHint } from "@/components/memory/memory-bridge-hint";
import { ExternalMemoryTakeoverBanner, MemoryRollbackWarningBanner } from "@/components/memory/external-memory-takeover-banner";
import { MemoryLimitControl } from "@/components/memory/memory-limit-control";
import { MemorySystemTabs } from "@/components/memory/memory-system-tabs";
import { PendingMemoryBanner } from "@/components/memory/pending-memory-dialog";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { isProfileAuthorityLocked, subscribeUiStore } from "@/lib/ui-store";
import { openPendingMemoryDialogAtom } from "@/stores/pending-memory";
import { activeProfileAtom } from "@/stores/ui";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import s from "./memory.module.css";

function timeAgo(ts: number | null | undefined): string {
  if (!ts) return "未创建";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (diff < 60) return "刚刚更新";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

function errorMessage(error: unknown): string {
  return formatOperationError(error);
}

function CapacityBar({
  label,
  used,
  limit,
  action,
}: {
  label: string;
  used: number;
  limit: number;
  action?: ReactNode;
}) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const tone = pct > 90 ? "err" : pct > 70 ? "warn" : "ok";
  return (
    <div className={s.capacity} data-tone={tone}>
      <div className={s.capacityHead}>
        <span>{label}</span>
        <div className={s.capacityMeta}>
          <span>{used.toLocaleString()} / {limit.toLocaleString()} 字符 · {pct}%</span>
          {action}
        </div>
      </div>
      <div className={s.capacityTrack}>
        <div className={s.capacityFill} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function MemoryRoute() {
  const profile = useActiveProfileName();
  return runtime.isRemote() ? <RemoteMemoryRoute /> : <LocalMemoryRoute key={profile} profile={profile} />;
}

function RemoteMemoryRoute() {
  const summary = useRemoteMemorySummary();
  const openPendingDialog = useSetAtom(openPendingMemoryDialogAtom);
  const data = summary.data;
  const pendingCount = data?.pending_count ?? 0;
  const refresh = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={summary.isFetching}
      leadingIcon={<ImRefreshIcon size={12} />}
      onClick={() => void summary.refetch()}
    >
      {summary.isError ? "重试" : "刷新"}
    </Button>
  );

  return (
    <SectionShell
      title="内置记忆"
      sub="远程连接 · 长期记忆与用户画像"
      tabs={<MemorySystemTabs active="memory" />}
    >
      <SettingsHero
        ok={summary.isSuccess && !!data}
        icon={<AiMemoryIcon size={24} />}
        eyebrow="远程连接"
        title="记忆摘要"
        description="这里可以查看远程 Hermes 的记忆后端和文件大小。要编辑内容，请到那台机器上打开对应文件。"
        badge={refresh}
      />
      {pendingCount > 0 ? (
        <div className={s.pendingWrap}>
          <PendingMemoryBanner pendingCount={pendingCount} onOpen={() => openPendingDialog()} />
        </div>
      ) : null}
      {summary.isPending ? (
        <LoadingState variant="page" label="正在读取远程记忆…" />
      ) : summary.isError ? (
        <div className={s.errorState} role="alert">读不到远程记忆，请检查连接后重试。</div>
      ) : !data ? (
        <p className={s.emptyState}>这个远程 Hermes 不支持查看记忆摘要。</p>
      ) : (
        <dl className={s.remoteSummary}>
          <div>
            <dt>记忆后端</dt>
            <dd>{data.active === "" ? "内置记忆" : data.active ?? "未知"}</dd>
          </div>
          {(["memory", "user"] as const).map((key) => {
            const bytes = data.builtin_files?.[key];
            return (
              <div key={key}>
                <dt>{key === "memory" ? "长期记忆" : "用户画像"}</dt>
                <dd>{bytes === undefined ? "未知" : `${bytes.toLocaleString()} 字节`}</dd>
              </div>
            );
          })}
        </dl>
      )}
    </SectionShell>
  );
}

function LocalMemoryRoute({ profile }: { profile: string }) {
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isScopeActive = useCallback(
    (startGen: number) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );

  const authorityLocked = useSyncExternalStore(
    subscribeUiStore,
    isProfileAuthorityLocked,
    () => false,
  );
  const memoryQuery = useMemory();
  const { data: config, isLoading: configLoading } = useConfig(true, profile);
  const configReady = !configLoading && config !== undefined && !authorityLocked;
  const patchConfig = usePatchConfig(profile);
  const saveCharLimits = useSaveMemoryCharLimits(profile);
  const memoryWriteEnabled = config?.memory?.memory_enabled !== false;
  const userProfileWriteEnabled = config?.memory?.user_profile_enabled !== false;
  const writeApprovalEnabled = config?.memory?.write_approval === true;
  const configuredExternalProvider =
    typeof config?.memory?.provider === "string" ? config.memory.provider.trim() : "";
  const takenOverByExternal = !memoryWriteEnabled && Boolean(configuredExternalProvider);
  const pendingSummary = useMemoryPendingSummary();
  const openPendingDialog = useSetAtom(openPendingMemoryDialogAtom);
  const pendingCount = pendingSummary.data?.pendingCount ?? 0;
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<"entries" | "profile">(
    searchParams.get("tab") === "profile" ? "profile" : "entries",
  );
  const addEntry = useAddMemoryEntry();
  const updateEntry = useUpdateMemoryEntry();
  const removeEntry = useRemoveMemoryEntry();
  const saveUser = useSaveUserProfile();
  const [showAdd, setShowAdd] = useState(false);
  const [limitEditorOpen, setLimitEditorOpen] = useState(false);
  const [newEntry, setNewEntry] = useState("");
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editContent, setEditContent] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const data = memoryQuery.data;
  const savedMemoryCharLimit =
    typeof config?.memory?.memory_char_limit === "number" &&
    Number.isInteger(config.memory.memory_char_limit) &&
    config.memory.memory_char_limit >= MIN_MEMORY_CHAR_LIMIT
      ? config.memory.memory_char_limit
      : (data?.memory.charLimit ?? DEFAULT_MEMORY_CHAR_LIMIT);
  const savedUserCharLimit =
    typeof config?.memory?.user_char_limit === "number" &&
    Number.isInteger(config.memory.user_char_limit) &&
    config.memory.user_char_limit >= MIN_USER_CHAR_LIMIT
      ? config.memory.user_char_limit
      : (data?.user.charLimit ?? DEFAULT_USER_CHAR_LIMIT);
  const prevSavedMemoryLimitRef = useRef(savedMemoryCharLimit);
  const prevSavedUserLimitRef = useRef(savedUserCharLimit);
  const [memoryLimitDraft, setMemoryLimitDraft] = useState(() => String(savedMemoryCharLimit));
  const [userLimitDraft, setUserLimitDraft] = useState(() => String(savedUserCharLimit));
  const [memoryLimitDirty, setMemoryLimitDirty] = useState(false);
  const [userLimitDirty, setUserLimitDirty] = useState(false);
  const [limitsFeedback, setLimitsFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [userContent, setUserContent] = useState(() => data?.user.content ?? "");
  const [userDirty, setUserDirty] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const savedFlashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (savedFlashTimerRef.current !== null) {
        window.clearTimeout(savedFlashTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (memoryLimitDirty || savedMemoryCharLimit === prevSavedMemoryLimitRef.current) return;
    prevSavedMemoryLimitRef.current = savedMemoryCharLimit;
    setMemoryLimitDraft(String(savedMemoryCharLimit));
  }, [memoryLimitDirty, savedMemoryCharLimit]);

  useEffect(() => {
    if (userLimitDirty || savedUserCharLimit === prevSavedUserLimitRef.current) return;
    prevSavedUserLimitRef.current = savedUserCharLimit;
    setUserLimitDraft(String(savedUserCharLimit));
  }, [savedUserCharLimit, userLimitDirty]);

  useEffect(() => {
    if (!authorityLocked) return;
    setConfirmDelete(null);
    setEditingIndex(null);
    setShowAdd(false);
  }, [authorityLocked]);

  useEffect(() => {
    if (!data || userDirty) return;
    setUserContent(data.user.content);
  }, [data, userDirty]);

  const handleSaveCharLimits = async () => {
    if (!configReady) return;
    setLimitsFeedback(null);
    const patch: MemoryCharLimitsPatch = {};
    if (memoryLimitDirty) {
      const trimmedMem = memoryLimitDraft.trim();
      const parsedMem = trimmedMem && /^\d+$/.test(trimmedMem) ? Number(trimmedMem) : NaN;
      if (
        !Number.isInteger(parsedMem) ||
        parsedMem < MIN_MEMORY_CHAR_LIMIT ||
        parsedMem > MAX_MEMORY_CHAR_LIMIT
      ) {
        setLimitsFeedback({
          tone: "err",
          text: `长期记忆字符上限必须是 ${MIN_MEMORY_CHAR_LIMIT}–${MAX_MEMORY_CHAR_LIMIT} 之间的整数（默认 ${DEFAULT_MEMORY_CHAR_LIMIT}）。`,
        });
        return;
      }
      patch.memoryCharLimit = parsedMem;
    }
    if (userLimitDirty) {
      const trimmedUser = userLimitDraft.trim();
      const parsedUser = trimmedUser && /^\d+$/.test(trimmedUser) ? Number(trimmedUser) : NaN;
      if (
        !Number.isInteger(parsedUser) ||
        parsedUser < MIN_USER_CHAR_LIMIT ||
        parsedUser > MAX_USER_CHAR_LIMIT
      ) {
        setLimitsFeedback({
          tone: "err",
          text: `用户画像字符上限必须是 ${MIN_USER_CHAR_LIMIT}–${MAX_USER_CHAR_LIMIT} 之间的整数（默认 ${DEFAULT_USER_CHAR_LIMIT}）。`,
        });
        return;
      }
      patch.userCharLimit = parsedUser;
    }
    if (patch.memoryCharLimit === undefined && patch.userCharLimit === undefined) {
      return;
    }
    const startGen = getProfileSwitchGeneration();
    try {
      await saveCharLimits.mutateAsync(patch);
      if (!isScopeActive(startGen)) return;
      if (patch.memoryCharLimit !== undefined) {
        prevSavedMemoryLimitRef.current = patch.memoryCharLimit;
        setMemoryLimitDirty(false);
      }
      if (patch.userCharLimit !== undefined) {
        prevSavedUserLimitRef.current = patch.userCharLimit;
        setUserLimitDirty(false);
      }
      setLimitsFeedback({ tone: "ok", text: "容量上限已保存，新对话起生效。" });
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setLimitsFeedback({ tone: "err", text: errorMessage(err) });
    }
  };

  const isLoading = memoryQuery.isLoading;
  const error =
    memoryQuery.error ||
    addEntry.error ||
    updateEntry.error ||
    removeEntry.error ||
    saveUser.error ||
    patchConfig.error;

  const handleAdd = () => {
    if (authorityLocked) return;
    const content = newEntry.trim();
    if (!content) return;
    addEntry.mutate(content, {
      onSuccess: () => {
        setNewEntry("");
        setShowAdd(false);
      },
    });
  };

  const handleSaveEdit = () => {
    if (authorityLocked) return;
    if (editingIndex === null || !editContent.trim()) return;
    updateEntry.mutate({ index: editingIndex, content: editContent.trim() }, {
      onSuccess: () => {
        setEditingIndex(null);
        setEditContent("");
      },
    });
  };

  const handleSaveUser = () => {
    if (authorityLocked) return;
    saveUser.mutate(userContent, {
      onSuccess: () => {
        setUserDirty(false);
        setSavedFlash(true);
        if (savedFlashTimerRef.current !== null) {
          window.clearTimeout(savedFlashTimerRef.current);
        }
        savedFlashTimerRef.current = window.setTimeout(() => {
          savedFlashTimerRef.current = null;
          setSavedFlash(false);
        }, 1600);
      },
    });
  };

  const tabActions = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={memoryQuery.isFetching}
      leadingIcon={<ImRefreshIcon size={12} />}
      onClick={() => {
        void memoryQuery.refetch();
        void pendingSummary.refetch();
      }}
    >
      刷新
    </Button>
  );

  const pageSub = data
    ? `长期事实与用户画像 · ${data.memory.entries.length} 条记忆`
    : "管理当前档案的长期记忆与用户画像";

  return (
    <SectionShell
      title="内置记忆"
      sub={pageSub}
      tabs={<MemorySystemTabs active="memory" />}
    >
      <div className={s.memoryPage}>
        {authorityLocked && (
          <Alert tone="danger" size="sm">
            档案状态尚未同步完成或本地界面存储未就绪，已暂时锁定记忆配置写入以避免误改档案，请刷新后重试。
          </Alert>
        )}
        <MemoryRollbackWarningBanner profile={profile} />
        {takenOverByExternal && (
          <ExternalMemoryTakeoverBanner
            profile={profile}
            activeProvider={configuredExternalProvider}
            disabled={!configReady}
          />
        )}
        <section className={hub.card} aria-label="内置记忆写入开关">
          <div className={hub.cardHead}>
            <div className={hub.cardHeadMeta}>
              <h3 className={hub.cardTitle}>记忆写入开关</h3>
              <p className={hub.cardSub}>
                控制 Hermes 是否自动将长期事实和用户偏好写入当前档案的内置记忆文件。
              </p>
            </div>
            <div className={hub.rowActions}>
              <span
                className={hub.badge}
                data-tone={memoryWriteEnabled && userProfileWriteEnabled ? "ok" : "warn"}
              >
                {memoryWriteEnabled && userProfileWriteEnabled
                  ? "事实与画像均开启"
                  : memoryWriteEnabled || userProfileWriteEnabled
                    ? "部分开启"
                    : "写入已关闭"}
              </span>
              {tabActions}
            </div>
          </div>
          <div>
            <div className={hub.row}>
              <div className={hub.rowText}>
                <div className={hub.rowLabel}>
                  <span>启用长期事实记忆</span>
                </div>
                <div className={hub.rowSub}>记录对话中沉淀的长期事实与经验。</div>
              </div>
              <button
                type="button"
                className={hub.toggle}
                aria-label="启用长期事实记忆"
                data-on={memoryWriteEnabled ? "true" : undefined}
                disabled={!configReady || patchConfig.isPending}
                onClick={() =>
                  patchConfig.mutate({
                    memory: { memory_enabled: !memoryWriteEnabled },
                  })
                }
              />
            </div>
            <div className={hub.row}>
              <div className={hub.rowText}>
                <div className={hub.rowLabel}>
                  <span>启用用户画像</span>
                </div>
                <div className={hub.rowSub}>记录你的偏好、常用环境与沟通习惯。</div>
              </div>
              <button
                type="button"
                className={hub.toggle}
                aria-label="启用用户画像"
                data-on={userProfileWriteEnabled ? "true" : undefined}
                disabled={!configReady || patchConfig.isPending}
                onClick={() =>
                  patchConfig.mutate({
                    memory: { user_profile_enabled: !userProfileWriteEnabled },
                  })
                }
              />
            </div>
            <div className={hub.row}>
              <div className={hub.rowText}>
                <div className={hub.rowLabel}>
                  <span>写入前需审批</span>
                </div>
                <div className={hub.rowSub}>
                  开启后，记忆更新前会弹出确认，后台提炼的记忆会先进入待审批列表。
                </div>
              </div>
              <button
                type="button"
                className={hub.toggle}
                aria-label="写入前需审批"
                aria-pressed={writeApprovalEnabled}
                data-on={writeApprovalEnabled ? "true" : undefined}
                disabled={!configReady || patchConfig.isPending}
                onClick={() =>
                  patchConfig.mutate({
                    memory: { write_approval: !writeApprovalEnabled },
                  })
                }
              />
            </div>
            <div className={hub.row}>
              <div className={hub.rowText}>
                <div className={hub.rowLabel}>
                  <span>长期记忆字符上限</span>
                </div>
                <div className={hub.rowSub}>
                  长期记忆容量上限（默认 {DEFAULT_MEMORY_CHAR_LIMIT} 字符，范围 {MIN_MEMORY_CHAR_LIMIT}–{MAX_MEMORY_CHAR_LIMIT}）。
                </div>
              </div>
              <Input
                type="number"
                min={MIN_MEMORY_CHAR_LIMIT}
                max={MAX_MEMORY_CHAR_LIMIT}
                step={1}
                inputMode="numeric"
                aria-label="长期记忆字符上限"
                placeholder={String(DEFAULT_MEMORY_CHAR_LIMIT)}
                disabled={!configReady || saveCharLimits.isPending}
                value={memoryLimitDraft}
                onChange={(event) => {
                  const next = event.target.value;
                  setMemoryLimitDraft(next);
                  setMemoryLimitDirty(next.trim() !== String(prevSavedMemoryLimitRef.current));
                  setLimitsFeedback(null);
                }}
                style={{ width: 120 }}
              />
            </div>
            <div className={hub.row}>
              <div className={hub.rowText}>
                <div className={hub.rowLabel}>
                  <span>用户画像字符上限</span>
                </div>
                <div className={hub.rowSub}>
                  用户画像容量上限（默认 {DEFAULT_USER_CHAR_LIMIT} 字符，范围 {MIN_USER_CHAR_LIMIT}–{MAX_USER_CHAR_LIMIT}）。
                </div>
              </div>
              <Input
                type="number"
                min={MIN_USER_CHAR_LIMIT}
                max={MAX_USER_CHAR_LIMIT}
                step={1}
                inputMode="numeric"
                aria-label="用户画像字符上限"
                placeholder={String(DEFAULT_USER_CHAR_LIMIT)}
                disabled={!configReady || saveCharLimits.isPending}
                value={userLimitDraft}
                onChange={(event) => {
                  const next = event.target.value;
                  setUserLimitDraft(next);
                  setUserLimitDirty(next.trim() !== String(prevSavedUserLimitRef.current));
                  setLimitsFeedback(null);
                }}
                style={{ width: 120 }}
              />
            </div>
          </div>
          {limitsFeedback ? (
            <div
              className={limitsFeedback.tone === "ok" ? hub.feedbackOk : hub.feedbackErr}
              role={limitsFeedback.tone === "err" ? "alert" : "status"}
            >
              {limitsFeedback.text}
            </div>
          ) : null}
          <div className={hub.rowActions}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={saveCharLimits.isPending}
              disabled={!configReady || saveCharLimits.isPending || (!memoryLimitDirty && !userLimitDirty)}
              onClick={() => void handleSaveCharLimits()}
            >
              保存容量上限
            </Button>
            {(memoryLimitDraft.trim() !== String(DEFAULT_MEMORY_CHAR_LIMIT) ||
              userLimitDraft.trim() !== String(DEFAULT_USER_CHAR_LIMIT)) ? (
              <Button
                type="button"
                variant="plain"
                size="sm"
                disabled={!configReady || saveCharLimits.isPending}
                onClick={() => {
                  setMemoryLimitDraft(String(DEFAULT_MEMORY_CHAR_LIMIT));
                  setUserLimitDraft(String(DEFAULT_USER_CHAR_LIMIT));
                  setMemoryLimitDirty(prevSavedMemoryLimitRef.current !== DEFAULT_MEMORY_CHAR_LIMIT);
                  setUserLimitDirty(prevSavedUserLimitRef.current !== DEFAULT_USER_CHAR_LIMIT);
                  setLimitsFeedback(null);
                }}
              >
                填入默认（{DEFAULT_MEMORY_CHAR_LIMIT} / {DEFAULT_USER_CHAR_LIMIT}）
              </Button>
            ) : null}
          </div>
        </section>

        {memoryQuery.isError && !data ? (
          <>
            {patchConfig.error ? (
              <div className={s.errorState} role="alert">{errorMessage(patchConfig.error)}</div>
            ) : null}
            <div className={s.errorState} role="alert">记忆读取失败：{errorMessage(memoryQuery.error)}</div>
            <Button type="button" variant="outline" onClick={() => void memoryQuery.refetch()}>重试</Button>
          </>
        ) : isLoading || !data ? (
          <>
            {patchConfig.error ? (
              <div className={s.errorState} role="alert">{errorMessage(patchConfig.error)}</div>
            ) : null}
            <LoadingState variant="page" label="正在加载记忆…" />
          </>
        ) : (
          <>
            {!data.memory.entries.length && !data.user.content.trim() && <MemoryBridgeHint />}
            <PendingMemoryBanner pendingCount={pendingCount} onOpen={() => openPendingDialog()} />

            <div className={s.capacityGrid}>
            <CapacityBar
              label="记忆"
              used={data.memory.charCount}
              limit={savedMemoryCharLimit}
              action={(
                <button
                  type="button"
                  className={s.limitToggleBtn}
                  aria-expanded={limitEditorOpen}
                  onClick={() => setLimitEditorOpen((prev) => !prev)}
                >
                  <UiSlidersIcon size={12} aria-hidden="true" />
                  <span>{limitEditorOpen ? "收起上限" : "上限"}</span>
                </button>
              )}
            />
            <CapacityBar label="用户画像" used={data.user.charCount} limit={savedUserCharLimit} />
          </div>

          {limitEditorOpen ? (
            <div className={s.limitDrawer}>
              <MemoryLimitControl
                currentLimit={savedMemoryCharLimit}
                used={data.memory.charCount}
                profile={profile}
                onSaved={(nextLimit) => {
                  prevSavedMemoryLimitRef.current = nextLimit;
                  setMemoryLimitDraft(String(nextLimit));
                  setMemoryLimitDirty(false);
                }}
              />
            </div>
          ) : null}

          <div className={s.tabs} role="tablist" aria-label="记忆类型">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "entries"}
              data-active={tab === "entries" ? "true" : undefined}
              onClick={() => setTab("entries")}
            >
              本地记忆 <span>{timeAgo(data.memory.lastModified)}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "profile"}
              data-active={tab === "profile" ? "true" : undefined}
              onClick={() => setTab("profile")}
            >
              用户画像 <span>{timeAgo(data.user.lastModified)}</span>
            </button>
          </div>

          {error && <div className={s.errorState} role="alert">{errorMessage(error)}</div>}

          {tab === "entries" && (
            <section className={s.panel}>
              <div className={s.panelHead}>
                <div>
                  <strong>{data.memory.entries.length} 条记忆</strong>
                  <span>保存在当前档案的长期记忆中</span>
                </div>
                <Button type="button" variant="solid" tone="accent" size="sm" disabled={authorityLocked} onClick={() => setShowAdd((v) => !v)}>
                  <CtrlPlusIcon size={16} /> 添加记忆
                </Button>
              </div>

              {showAdd && (
                <div className={s.formCard}>
                  <textarea
                    value={newEntry}
                    disabled={authorityLocked}
                    onChange={(event) => setNewEntry(event.target.value)}
                    placeholder="例如：我习惯用 TypeScript，改代码前先跑一遍类型检查。"
                    rows={3}
                    autoFocus
                  />
                  <div className={s.formActions}>
                    <span>{newEntry.length} 字符</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => { setShowAdd(false); setNewEntry(""); }}>取消</Button>
                    <Button type="button" variant="solid" tone="accent" size="sm" onClick={handleAdd} loading={addEntry.isPending} disabled={!newEntry.trim() || authorityLocked}>保存</Button>
                  </div>
                </div>
              )}

              {data.memory.entries.length === 0 ? (
                <div className={s.emptyState}>
                  <AiMemoryIcon size={20} />
                  还没有记忆。Hermes 会在对话中自动记下重要的事，你也可以手动添加。
                </div>
              ) : (
                <div className={s.entryList}>
                  {data.memory.entries.map((entry) => (
                    <article
                      key={entry.index}
                      className={s.entryCard}
                      data-editing={editingIndex === entry.index ? "true" : undefined}
                      data-confirming={confirmDelete === entry.index ? "true" : undefined}
                    >
                      {editingIndex === entry.index ? (
                        <div className={s.formCard}>
                          <textarea value={editContent} disabled={authorityLocked} onChange={(event) => setEditContent(event.target.value)} rows={3} autoFocus />
                          <div className={s.formActions}>
                            <span>{editContent.length} 字符</span>
                            <Button type="button" variant="outline" size="sm" onClick={() => setEditingIndex(null)}>取消</Button>
                            <Button type="button" variant="solid" tone="accent" size="sm" onClick={handleSaveEdit} loading={updateEntry.isPending} disabled={!editContent.trim() || authorityLocked}>保存</Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p>{entry.content}</p>
                          <div className={s.entryActions}>
                            <Button type="button" variant="plain" size="xs" disabled={authorityLocked} onClick={() => { setEditingIndex(entry.index); setEditContent(entry.content); }}>编辑</Button>
                            {confirmDelete === entry.index ? (
                              <span className={s.confirmDelete}>
                                确定删除？
                                <Button
                                  type="button"
                                  variant="plain"
                                  size="xs"
                                  disabled={removeEntry.isPending || authorityLocked}
                                  onClick={() => {
                                    if (removeEntry.isPending || authorityLocked) return;
                                    removeEntry.mutate(entry.index, { onSuccess: () => setConfirmDelete(null) });
                                  }}
                                >
                                  是
                                </Button>
                                <Button type="button" variant="plain" size="xs" disabled={removeEntry.isPending} onClick={() => setConfirmDelete(null)}>否</Button>
                              </span>
                            ) : (
                              <Button type="button" variant="plain" size="xs" aria-label="删除记忆" disabled={authorityLocked} onClick={() => setConfirmDelete(entry.index)}><ChatDeleteIcon size={12} /></Button>
                            )}
                          </div>
                        </>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {tab === "profile" && (
            <section className={s.panel}>
              <div className={s.panelHead}>
                <div>
                  <strong>用户画像</strong>
                  <span>告诉 Hermes 你是谁、有什么偏好、用什么环境、喜欢怎样沟通。</span>
                </div>
                {savedFlash && <span className={s.saved}>已保存</span>}
              </div>
              <div className={s.profileEditor}>
                <textarea
                  className={s.profileTextarea}
                  value={userContent}
                  disabled={authorityLocked}
                  onChange={(event) => { setUserContent(event.target.value); setUserDirty(true); }}
                  placeholder="姓名小李，使用 macOS 和 zsh，偏好简洁的中文回答。"
                  rows={9}
                />
                <div className={`${s.formActions} ${s.profileFooter}`}>
                  <span>{userContent.length} / {data.user.charLimit} 字符</span>
                  <Button type="button" variant="solid" tone="accent" size="sm" onClick={handleSaveUser} loading={saveUser.isPending} disabled={!userDirty || authorityLocked}>保存画像</Button>
                </div>
              </div>
            </section>
          )}
          </>
        )}
      </div>
    </SectionShell>
  );
}
