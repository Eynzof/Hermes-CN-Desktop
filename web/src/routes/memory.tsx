import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSetAtom } from "jotai";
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
  useAddMemoryEntry,
  useMemory,
  useRemoveMemoryEntry,
  useRemoteMemorySummary,
  useSaveUserProfile,
  useUpdateMemoryEntry,
} from "@/hooks/use-memory";
import hub from "@/components/settings/capability-hub.module.css";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { Button, LoadingState } from "@hermes/shared-ui";
import { MemoryLimitControl } from "@/components/memory/memory-limit-control";
import { MemorySystemTabs } from "@/components/memory/memory-system-tabs";
import { PendingMemoryBanner } from "@/components/memory/pending-memory-dialog";
import { openPendingMemoryDialogAtom } from "@/stores/pending-memory";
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
  return error instanceof Error ? error.message : String(error);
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
  return runtime.isRemote() ? <RemoteMemoryRoute /> : <LocalMemoryRoute />;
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
      title="记忆系统"
      sub="远程连接 · MEMORY.md / USER.md"
      tabs={<MemorySystemTabs active="memory" end={refresh} />}
    >
      <SettingsHero
        ok={summary.isSuccess && !!data}
        icon={<AiMemoryIcon size={24} />}
        eyebrow="远程连接"
        title="记忆摘要"
        description="这里可以查看远程 Hermes 的记忆后端和文件大小。要编辑内容，请到那台机器上打开对应文件。"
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
                <dt>{key === "memory" ? "MEMORY.md" : "USER.md"}</dt>
                <dd>{bytes === undefined ? "未知" : `${bytes.toLocaleString()} 字节`}</dd>
              </div>
            );
          })}
        </dl>
      )}
    </SectionShell>
  );
}

function LocalMemoryRoute() {
  const profile = useActiveProfileName();
  const memoryQuery = useMemory();
  const { data: config } = useConfig();
  const patchConfig = usePatchConfig();
  const memoryWriteEnabled = config?.memory?.memory_enabled !== false;
  const userProfileWriteEnabled = config?.memory?.user_profile_enabled !== false;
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
  const [userContent, setUserContent] = useState("");
  const [userDirty, setUserDirty] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const syncedProfileRef = useRef(profile);
  const savedFlashTimerRef = useRef<number | null>(null);

  const data = memoryQuery.data;

  useEffect(() => {
    return () => {
      if (savedFlashTimerRef.current !== null) {
        window.clearTimeout(savedFlashTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (syncedProfileRef.current !== profile) {
      syncedProfileRef.current = profile;
      if (savedFlashTimerRef.current !== null) {
        window.clearTimeout(savedFlashTimerRef.current);
        savedFlashTimerRef.current = null;
      }
      setShowAdd(false);
      setLimitEditorOpen(false);
      setNewEntry("");
      setEditingIndex(null);
      setEditContent("");
      setConfirmDelete(null);
      setUserDirty(false);
      setSavedFlash(false);
      setUserContent(data?.user.content ?? "");
      addEntry.reset();
      updateEntry.reset();
      removeEntry.reset();
      saveUser.reset();
      patchConfig.reset();
      return;
    }
    if (!data || userDirty) return;
    setUserContent(data.user.content);
  }, [data, profile, userDirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const isLoading = memoryQuery.isLoading;
  const error =
    memoryQuery.error ||
    addEntry.error ||
    updateEntry.error ||
    removeEntry.error ||
    saveUser.error ||
    patchConfig.error;

  const handleAdd = () => {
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
    if (editingIndex === null || !editContent.trim()) return;
    updateEntry.mutate({ index: editingIndex, content: editContent.trim() }, {
      onSuccess: () => {
        setEditingIndex(null);
        setEditContent("");
      },
    });
  };

  const handleSaveUser = () => {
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
    ? `长期事实与用户画像（MEMORY.md / USER.md）· ${data.memory.entries.length} 条记忆`
    : "管理当前档案的长期记忆与用户画像";

  return (
    <SectionShell
      title="记忆系统"
      sub={pageSub}
      tabs={<MemorySystemTabs active="memory" end={tabActions} />}
    >
      <div className={s.memoryPage}>
        <section className={hub.card} aria-label="内置记忆写入开关">
          <div className={hub.cardHead}>
            <div className={hub.cardHeadMeta}>
              <h3 className={hub.cardTitle}>记忆写入开关</h3>
              <p className={hub.cardSub}>
                控制 Hermes 是否自动将长期事实和用户偏好写入当前档案的内置记忆文件。
              </p>
            </div>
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
          </div>
          <div>
            <div className={hub.row}>
              <div className={hub.rowText}>
                <div className={hub.rowLabel}>
                  <span>启用长期事实记忆</span>
                  <code className={hub.mono}>memory.memory_enabled</code>
                </div>
                <div className={hub.rowSub}>写入当前档案的 memories/MEMORY.md。</div>
              </div>
              <button
                type="button"
                className={hub.toggle}
                aria-label="启用长期事实记忆"
                data-on={memoryWriteEnabled ? "true" : undefined}
                disabled={patchConfig.isPending}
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
                  <code className={hub.mono}>memory.user_profile_enabled</code>
                </div>
                <div className={hub.rowSub}>写入当前档案的 memories/USER.md。</div>
              </div>
              <button
                type="button"
                className={hub.toggle}
                aria-label="启用用户画像"
                data-on={userProfileWriteEnabled ? "true" : undefined}
                disabled={patchConfig.isPending}
                onClick={() =>
                  patchConfig.mutate({
                    memory: { user_profile_enabled: !userProfileWriteEnabled },
                  })
                }
              />
            </div>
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
            <PendingMemoryBanner pendingCount={pendingCount} onOpen={() => openPendingDialog()} />

            <div className={s.capacityGrid}>
            <CapacityBar
              label="记忆"
              used={data.memory.charCount}
              limit={data.memory.charLimit}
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
            <CapacityBar label="用户画像" used={data.user.charCount} limit={data.user.charLimit} />
          </div>

          {limitEditorOpen ? (
            <div className={s.limitDrawer}>
              <MemoryLimitControl currentLimit={data.memory.charLimit} used={data.memory.charCount} />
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
                  <span>保存在当前档案的 memories/MEMORY.md</span>
                </div>
                <Button type="button" variant="solid" tone="accent" size="sm" onClick={() => setShowAdd((v) => !v)}>
                  <CtrlPlusIcon size={16} /> 添加记忆
                </Button>
              </div>

              {showAdd && (
                <div className={s.formCard}>
                  <textarea
                    value={newEntry}
                    onChange={(event) => setNewEntry(event.target.value)}
                    placeholder="例如：我习惯用 TypeScript，改代码前先跑一遍类型检查。"
                    rows={3}
                    autoFocus
                  />
                  <div className={s.formActions}>
                    <span>{newEntry.length} 字符</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => { setShowAdd(false); setNewEntry(""); }}>取消</Button>
                    <Button type="button" variant="solid" tone="accent" size="sm" onClick={handleAdd} loading={addEntry.isPending} disabled={!newEntry.trim()}>保存</Button>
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
                          <textarea value={editContent} onChange={(event) => setEditContent(event.target.value)} rows={3} autoFocus />
                          <div className={s.formActions}>
                            <span>{editContent.length} 字符</span>
                            <Button type="button" variant="outline" size="sm" onClick={() => setEditingIndex(null)}>取消</Button>
                            <Button type="button" variant="solid" tone="accent" size="sm" onClick={handleSaveEdit} loading={updateEntry.isPending} disabled={!editContent.trim()}>保存</Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p>{entry.content}</p>
                          <div className={s.entryActions}>
                            <Button type="button" variant="plain" size="xs" onClick={() => { setEditingIndex(entry.index); setEditContent(entry.content); }}>编辑</Button>
                            {confirmDelete === entry.index ? (
                              <span className={s.confirmDelete}>
                                确定删除？
                                <Button
                                  type="button"
                                  variant="plain"
                                  size="xs"
                                  disabled={removeEntry.isPending}
                                  onClick={() => {
                                    if (removeEntry.isPending) return;
                                    removeEntry.mutate(entry.index, { onSuccess: () => setConfirmDelete(null) });
                                  }}
                                >
                                  是
                                </Button>
                                <Button type="button" variant="plain" size="xs" disabled={removeEntry.isPending} onClick={() => setConfirmDelete(null)}>否</Button>
                              </span>
                            ) : (
                              <Button type="button" variant="plain" size="xs" aria-label="删除记忆" onClick={() => setConfirmDelete(entry.index)}><ChatDeleteIcon size={12} /></Button>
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
                  onChange={(event) => { setUserContent(event.target.value); setUserDirty(true); }}
                  placeholder="姓名小李，使用 macOS 和 zsh，偏好简洁的中文回答。"
                  rows={9}
                />
                <div className={`${s.formActions} ${s.profileFooter}`}>
                  <span>{userContent.length} / {data.user.charLimit} 字符</span>
                  <Button type="button" variant="solid" tone="accent" size="sm" onClick={handleSaveUser} loading={saveUser.isPending} disabled={!userDirty}>保存画像</Button>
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
