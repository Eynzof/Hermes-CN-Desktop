import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "jotai";
import { Alert, Button, Input, LoadingState } from "@hermes/shared-ui";
import type { EnvVarInfo } from "@hermes/protocol";
import { SHARED_KEY_DEPENDENTS } from "@/components/settings/toolset-shared";
import { CopyButton } from "@/components/ui/copy-button";
import { useDeleteEnv, useEnvVars, useRevealEnv, useSetEnv } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { translateEnvCategory, translateEnvVar } from "@/lib/env-translations";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import s from "@/components/settings/capability-hub.module.css";

const CATEGORY_ORDER = ["provider", "tool", "messaging", "setting", "service"] as const;

export function EnvVarsSection() {
  const profile = useActiveProfileName();
  return <EnvVarsSectionInner key={profile} profile={profile} />;
}

function EnvVarsSectionInner({ profile }: { profile: string }) {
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

  const { data: envVars, isLoading, isError, error, refetch } = useEnvVars(profile);
  const setEnv = useSetEnv(profile);
  const deleteEnv = useDeleteEnv(profile);
  const revealEnv = useRevealEnv(profile);

  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [actionSaved, setActionSaved] = useState("");

  const entries = useMemo(() => {
    const raw = Object.entries(envVars ?? {});
    return raw.sort(([keyA, infoA], [keyB, infoB]) => {
      if (infoA.is_set !== infoB.is_set) return infoA.is_set ? -1 : 1;
      const catA = CATEGORY_ORDER.indexOf(infoA.category as (typeof CATEGORY_ORDER)[number]);
      const catB = CATEGORY_ORDER.indexOf(infoB.category as (typeof CATEGORY_ORDER)[number]);
      if (catA !== catB) return (catA === -1 ? 99 : catA) - (catB === -1 ? 99 : catB);
      return keyA.localeCompare(keyB);
    });
  }, [envVars]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: entries.length, set: 0 };
    for (const [, info] of entries) {
      if (info.is_set) map.set += 1;
      const cat = info.category || "other";
      map[cat] = (map[cat] ?? 0) + 1;
    }
    return map;
  }, [entries]);

  const categories = useMemo(() => {
    const present = new Set(entries.map(([, info]) => info.category || "other"));
    const ordered: string[] = [];
    for (const cat of CATEGORY_ORDER) {
      if (present.has(cat)) ordered.push(cat);
    }
    for (const cat of present) {
      if (!ordered.includes(cat)) ordered.push(cat);
    }
    return ordered;
  }, [entries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter(([key, info]) => {
      if (categoryFilter === "set" && !info.is_set) return false;
      if (categoryFilter !== "all" && categoryFilter !== "set" && (info.category || "other") !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const translated = translateEnvVar(key, info);
      return (
        key.toLowerCase().includes(q) ||
        translated.label.toLowerCase().includes(q) ||
        translated.description.toLowerCase().includes(q) ||
        info.description.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, entries, search]);

  const handleSave = async (key: string) => {
    const value = editValue.trim();
    if (!value) {
      setActionError("请输入要保存的环境变量值。");
      return;
    }
    const startGen = getProfileSwitchGeneration();
    setActionError("");
    setActionSaved("");
    try {
      await setEnv.mutateAsync({ key, value });
      if (!isScopeActive(startGen)) return;
      setEditingKey(null);
      setEditValue("");
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setActionSaved(`已保存 ${key}`);
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setActionError(err instanceof Error ? err.message : "保存失败");
    }
  };

  const handleDelete = async (key: string) => {
    const startGen = getProfileSwitchGeneration();
    setActionError("");
    setActionSaved("");
    try {
      await deleteEnv.mutateAsync(key);
      if (!isScopeActive(startGen)) return;
      setConfirmDeleteKey(null);
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setActionSaved(`已删除 ${key}`);
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setActionError(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleToggleReveal = async (key: string) => {
    if (revealed[key]) {
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    setActionError("");
    try {
      const res = await revealEnv.mutateAsync(key);
      if (!isScopeActive(startGen)) return;
      setRevealed((prev) => ({ ...prev, [key]: res.value }));
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setActionError(err instanceof Error ? err.message : "读取明文失败");
    }
  };

  if (isLoading) {
    return <LoadingState variant="page" label="正在读取环境变量…" />;
  }

  if (isError) {
    return (
      <Alert
        tone="danger"
        title="无法读取环境变量"
        actions={<Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>重试</Button>}
      >
        <p>{error instanceof Error ? error.message : "请确认内核已就绪。"}</p>
      </Alert>
    );
  }

  return (
    <div className={s.page}>
      <section className={s.card}>
        <div className={s.cardHead}>
          <div className={s.cardHeadMeta}>
            <h3 className={s.cardTitle}>密钥与环境变量</h3>
            <p className={s.cardSub}>
              查看与管理当前档案 <code>.env</code> 中的全部 {entries.length} 项凭证。常用能力密钥也可在对应配置页内直接填写。
            </p>
          </div>
          <span className={s.badge} data-tone="ok">{counts.set} 项已设置</span>
        </div>

        <Input
          aria-label="搜索环境变量"
          placeholder={`搜索全部 ${entries.length} 个环境变量（如 FIRECRAWL、EXA、FEISHU、FAL）…`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />

        <div className={s.filterPills} role="group" aria-label="按分类筛选环境变量">
          <button
            type="button"
            className={s.filterPill}
            data-active={categoryFilter === "all" ? "true" : undefined}
            onClick={() => setCategoryFilter("all")}
          >
            <span>全部</span>
            <span className={s.filterPillCount}>{counts.all}</span>
          </button>
          <button
            type="button"
            className={s.filterPill}
            data-active={categoryFilter === "set" ? "true" : undefined}
            onClick={() => setCategoryFilter("set")}
          >
            <span>已设置</span>
            <span className={s.filterPillCount}>{counts.set}</span>
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={s.filterPill}
              data-active={categoryFilter === cat ? "true" : undefined}
              onClick={() => setCategoryFilter(cat)}
            >
              <span>{translateEnvCategory(cat)}</span>
              <span className={s.filterPillCount}>{counts[cat] ?? 0}</span>
            </button>
          ))}
        </div>

        {actionError ? <div className={s.feedbackErr} role="alert">{actionError}</div> : null}
        {actionSaved ? <div className={s.feedbackOk}>{actionSaved}</div> : null}

        <div>
          {filtered.length === 0 ? (
            <p className={s.cardSub}>没有匹配的环境变量。</p>
          ) : (
            filtered.map(([key, info]: [string, EnvVarInfo]) => {
              const translated = translateEnvVar(key, info);
              const deps = SHARED_KEY_DEPENDENTS[key];
              const isEditing = editingKey === key;
              const isConfirming = confirmDeleteKey === key;
              const plain = revealed[key];

              return (
                <div key={key} className={s.envRow}>
                  <div className={s.envRowMeta}>
                    <div className={s.rowLabel}>
                      <span>{translated.label}</span>
                      <code className={s.mono}>{key}</code>
                      <span className={s.badge}>{translateEnvCategory(info.category)}</span>
                      {deps ? (
                        <span className={s.badge} data-tone="warn">
                          共享：{deps.join(" / ")}
                        </span>
                      ) : null}
                    </div>
                    <div className={s.rowSub}>{translated.description}</div>

                    {isEditing ? (
                      <div className={s.inlineKeyRow} style={{ marginTop: 8 }}>
                        <Input
                          className={s.inlineKeyInput}
                          type={info.is_password ? "password" : "text"}
                          aria-label={`编辑 ${key}`}
                          value={editValue}
                          placeholder={`输入 ${key} 的新值`}
                          onChange={(event) => setEditValue(event.target.value)}
                        />
                        <Button
                          type="button"
                          variant="solid"
                          tone="accent"
                          size="xs"
                          loading={setEnv.isPending}
                          onClick={() => void handleSave(key)}
                        >
                          保存
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setEditingKey(null);
                            setEditValue("");
                          }}
                        >
                          取消
                        </Button>
                      </div>
                    ) : null}

                    {isConfirming ? (
                      <div style={{ marginTop: 8 }}>
                        <Alert
                          tone="warning"
                          layout="inline"
                          actions={(
                            <div className={s.rowActions}>
                              <Button
                                type="button"
                                variant="outline"
                                tone="danger"
                                size="xs"
                                loading={deleteEnv.isPending}
                                onClick={() => void handleDelete(key)}
                              >
                                确认删除
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={() => setConfirmDeleteKey(null)}
                              >
                                取消
                              </Button>
                            </div>
                          )}
                        >
                          <p>
                            确定删除 <code>{key}</code>？
                            {deps ? `该凭证被 ${deps.join("、")} 共享。` : "删除后依赖它的服务将不可用。"}
                          </p>
                        </Alert>
                      </div>
                    ) : null}
                  </div>

                  <div className={s.envRowControls}>
                    {info.is_set ? (
                      <>
                        <span className={`${s.badge} ${s.mono}`} data-tone="ok">
                          {plain ?? info.redacted_value ?? "已设置"}
                        </span>
                        {plain ? <CopyButton text={plain}>复制</CopyButton> : null}
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => void handleToggleReveal(key)}
                        >
                          {plain ? "隐藏" : "查看"}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setEditingKey(key);
                            setEditValue("");
                            setConfirmDeleteKey(null);
                          }}
                        >
                          修改
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          tone="danger"
                          size="xs"
                          onClick={() => {
                            setConfirmDeleteKey(isConfirming ? null : key);
                            setEditingKey(null);
                          }}
                        >
                          删除
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className={s.badge}>未设置</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setEditingKey(key);
                            setEditValue("");
                            setConfirmDeleteKey(null);
                          }}
                        >
                          设置
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
