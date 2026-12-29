import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "jotai";
import { Button, Input, LoadingState, Select } from "@hermes/shared-ui";
import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { useConfig, useConfigSchema, useModelInfo, usePatchConfig } from "@/hooks/use-config";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { describeAuxiliarySlot } from "@/lib/auxiliary-config";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

const DEFAULT_CONTEXT_ENGINE = "compressor";
const DEFAULT_COMPRESSION_THRESHOLD_PCT = 50;
const DEFAULT_PROTECT_LAST_N = 20;

export function ModelsContextRoute() {
  const profile = useActiveProfileName();
  return <ModelsContextRouteInner key={profile} profile={profile} />;
}

function ModelsContextRouteInner({ profile }: { profile: string }) {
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

  const { sub, counts } = useModelsHubMeta();
  const { data: config, isLoading, refetch: refetchConfig } = useConfig(true, profile);
  const { data: modelInfo, refetch: refetchModelInfo } = useModelInfo(profile);
  const { data: schema } = useConfigSchema();
  const patchConfig = usePatchConfig(profile);

  const savedContextWindow =
    typeof config?.model_context_length === "number" && config.model_context_length > 0
      ? String(config.model_context_length)
      : "";
  const savedEngine =
    typeof config?.context?.engine === "string" && config.context.engine.trim()
      ? config.context.engine.trim()
      : DEFAULT_CONTEXT_ENGINE;
  const savedCompressionEnabled = config?.compression?.enabled !== false;
  const rawThreshold = config?.compression?.threshold;
  const savedThresholdPct =
    typeof rawThreshold === "number" && Number.isFinite(rawThreshold)
      ? Math.round(rawThreshold <= 1 ? rawThreshold * 100 : rawThreshold)
      : DEFAULT_COMPRESSION_THRESHOLD_PCT;
  const savedProtectLastN =
    typeof config?.compression?.protect_last_n === "number"
      ? String(config.compression.protect_last_n)
      : String(DEFAULT_PROTECT_LAST_N);

  const [contextWindow, setContextWindow] = useState(savedContextWindow);
  const [contextWindowDirty, setContextWindowDirty] = useState(false);
  const prevSavedContextWindowRef = useRef(savedContextWindow);
  const [compressionEnabled, setCompressionEnabled] = useState(savedCompressionEnabled);
  const [engine, setEngine] = useState(savedEngine);
  const [thresholdPct, setThresholdPct] = useState(savedThresholdPct);
  const [protectLastN, setProtectLastN] = useState(savedProtectLastN);
  const [policyDirty, setPolicyDirty] = useState(false);
  const savedPolicyKey = `${savedCompressionEnabled}|${savedEngine}|${savedThresholdPct}|${savedProtectLastN}`;
  const prevSavedPolicyKeyRef = useRef(savedPolicyKey);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (contextWindowDirty || savedContextWindow === prevSavedContextWindowRef.current) return;
    prevSavedContextWindowRef.current = savedContextWindow;
    setContextWindow(savedContextWindow);
  }, [contextWindowDirty, savedContextWindow]);

  useEffect(() => {
    if (policyDirty || savedPolicyKey === prevSavedPolicyKeyRef.current) return;
    prevSavedPolicyKeyRef.current = savedPolicyKey;
    setCompressionEnabled(savedCompressionEnabled);
    setEngine(savedEngine);
    setThresholdPct(savedThresholdPct);
    setProtectLastN(savedProtectLastN);
  }, [policyDirty, savedCompressionEnabled, savedEngine, savedPolicyKey, savedProtectLastN, savedThresholdPct]);

  const schemaEngineOptions = schema?.fields?.["context.engine"]?.options;
  const engineOptions = Array.from(
    new Set([DEFAULT_CONTEXT_ENGINE, ...(schemaEngineOptions ?? []), engine].filter(Boolean)),
  );

  const autoContextLength = modelInfo?.auto_context_length ?? 0;
  const configContextLength = modelInfo?.config_context_length ?? 0;
  const effectiveContextLength = modelInfo?.effective_context_length ?? 0;

  const savePolicy = async () => {
    setFeedback(null);

    let nextContextLength: number | undefined;
    if (contextWindowDirty) {
      const trimmedCtx = contextWindow.trim();
      if (!trimmedCtx || trimmedCtx === "0") {
        nextContextLength = 0;
      } else if (!/^\d+$/.test(trimmedCtx)) {
        setFeedback({
          tone: "err",
          text: "模型上下文窗口必须是正整数（留空或填 0 表示恢复自动探测）。",
        });
        return;
      } else {
        const parsedCtx = Number(trimmedCtx);
        if (!Number.isSafeInteger(parsedCtx) || parsedCtx < 1) {
          setFeedback({
            tone: "err",
            text: "模型上下文窗口必须是正整数（留空或填 0 表示恢复自动探测）。",
          });
          return;
        }
        nextContextLength = parsedCtx;
      }
    }

    const trimmedProtect = protectLastN.trim();
    if (!trimmedProtect) {
      setFeedback({ tone: "err", text: `请填写保护最近消息数（非负整数，默认 ${DEFAULT_PROTECT_LAST_N}）。` });
      return;
    }
    const parsedProtect = Number(trimmedProtect);
    if (!Number.isInteger(parsedProtect) || parsedProtect < 0) {
      setFeedback({ tone: "err", text: "保护最近消息数必须是非负整数。" });
      return;
    }
    const clampedPct = Math.min(95, Math.max(20, Math.round(thresholdPct)));
    const startGen = getProfileSwitchGeneration();
    const payload: Record<string, unknown> = {
      context: { engine },
      compression: {
        enabled: compressionEnabled,
        threshold: Number((clampedPct / 100).toFixed(2)),
        protect_last_n: parsedProtect,
      },
    };
    if (nextContextLength !== undefined) {
      // Send nested `model.context_length` (never top-level `model_context_length`, which Core
      // `_denormalize_config_from_web` pops on 0 so `_deep_merge` silently leaves the old value
      // on disk — P1-1). If disk `model` could still be a bare string, include `default`.
      const needsModelDefault =
        !modelInfo?.provider &&
        !(typeof config?.model_context_length === "number" && config.model_context_length > 0) &&
        typeof config?.model === "string" &&
        config.model.trim().length > 0;
      payload.model = needsModelDefault
        ? { default: (config.model as string).trim(), context_length: nextContextLength }
        : { context_length: nextContextLength };
    }

    try {
      await patchConfig.mutateAsync(payload);
      if (!isScopeActive(startGen)) return;
      if (nextContextLength !== undefined && typeof refetchConfig === "function") {
        const readback = await refetchConfig();
        void refetchModelInfo?.();
        if (!isScopeActive(startGen)) return;
        if (readback?.isError || readback?.error) {
          setFeedback({
            tone: "err",
            text: "上下文配置已提交，但回读确认失败，请刷新页面核对是否生效。",
          });
          return;
        }
        if (readback?.data !== undefined) {
          const persisted =
            typeof readback.data.model_context_length === "number" && readback.data.model_context_length > 0
              ? readback.data.model_context_length
              : 0;
          if (persisted !== nextContextLength) {
            setFeedback({
              tone: "err",
              text: `上下文窗口保存未生效：期望 ${nextContextLength === 0 ? "自动探测（0）" : nextContextLength}，实际回读为 ${persisted === 0 ? "自动探测（0）" : persisted}。`,
            });
            return;
          }
        }
      }
      if (nextContextLength !== undefined) {
        prevSavedContextWindowRef.current = nextContextLength > 0 ? String(nextContextLength) : "";
      }
      setContextWindowDirty(false);
      setPolicyDirty(false);
      if (nextContextLength === 0) {
        setContextWindow("");
      }
      setFeedback({ tone: "ok", text: "上下文窗口与压缩策略已保存。" });
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setFeedback({ tone: "err", text: err instanceof Error ? err.message : "保存失败" });
    }
  };

  return (
    <SectionShell title="模型" sub={sub} tabs={<ModelsHubTabs active="context" counts={counts} />}>
      {isLoading || !config ? (
        <LoadingState variant="page" label="正在加载上下文配置…" />
      ) : (
        <div className={s.page}>
          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>上下文窗口与压缩策略</h3>
                <p className={s.cardSub}>
                  统一管理当前主模型的上下文窗口覆盖与自动压缩触发条件；外部引擎不可用时内核会自动回退内置引擎。
                </p>
              </div>
              <span className={s.badge} data-tone="ok">
                当前引擎：{engine === DEFAULT_CONTEXT_ENGINE ? "内置压缩器（compressor）" : engine}
              </span>
            </div>

            <div>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>模型上下文窗口（token）</span>
                    <code className={s.mono}>model.context_length</code>
                  </div>
                  <div className={s.rowSub}>
                    留空或填 0 使用自动探测；本地或自建模型探测不准时可在此显式指定，压缩阈值会按此窗口计算。
                    {effectiveContextLength > 0 || autoContextLength > 0 ? (
                      <>
                        {" "}当前自动探测 {autoContextLength > 0 ? autoContextLength.toLocaleString() : "未知"}
                        {" · "}覆盖 {configContextLength > 0 ? configContextLength.toLocaleString() : "自动"}
                        {" · "}生效 {effectiveContextLength > 0 ? effectiveContextLength.toLocaleString() : "未知"}。
                      </>
                    ) : null}
                  </div>
                </div>
                <div className={s.rowActions}>
                  <Input
                    type="text"
                    inputMode="numeric"
                    aria-label="模型上下文窗口"
                    placeholder={
                      effectiveContextLength > 0
                        ? `自动（约 ${effectiveContextLength.toLocaleString()}）`
                        : "自动探测（0 = 自动）"
                    }
                    value={contextWindow}
                    onChange={(event) => {
                      setContextWindow(event.target.value);
                      setContextWindowDirty(true);
                      setFeedback(null);
                    }}
                    style={{ width: 180 }}
                  />
                  {contextWindow.trim() !== "" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        setContextWindow("");
                        setContextWindowDirty(true);
                        setFeedback(null);
                      }}
                    >
                      恢复自动
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>启用自动上下文压缩</span>
                    <code className={s.mono}>compression.enabled</code>
                  </div>
                  <div className={s.rowSub}>对话接近上下文窗口阈值时自动执行摘要压缩（Core 默认开启）。</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="启用自动上下文压缩"
                  aria-checked={compressionEnabled}
                  className={s.toggle}
                  data-on={compressionEnabled ? "true" : undefined}
                  onClick={() => {
                    setCompressionEnabled((prev) => !prev);
                    setPolicyDirty(true);
                    setFeedback(null);
                  }}
                />
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>上下文压缩引擎</span>
                    <code className={s.mono}>context.engine</code>
                  </div>
                  <div className={s.rowSub}>控制长对话达到阈值时负责摘要与压缩的引擎实现（Core 默认 compressor）。</div>
                </div>
                <div className={s.rowActions}>
                  <Select
                    aria-label="上下文压缩引擎"
                    fullWidth={false}
                    value={engine}
                    onChange={(event) => {
                      setEngine(event.target.value);
                      setPolicyDirty(true);
                      setFeedback(null);
                    }}
                    style={{ width: 240 }}
                  >
                    {engineOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt === DEFAULT_CONTEXT_ENGINE ? "内置上下文压缩引擎（默认）" : opt}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>自动压缩阈值</span>
                    <code className={s.mono}>compression.threshold</code>
                  </div>
                  <div className={s.rowSub}>
                    对话占用达到有效上下文窗口该比例时触发摘要压缩（Core 默认 {DEFAULT_COMPRESSION_THRESHOLD_PCT}%；小于 512K 的窗口内核会自动抬升下限至 75%）。
                  </div>
                </div>
                <div className={s.rowActions}>
                  <input
                    type="range"
                    min={20}
                    max={95}
                    step={5}
                    aria-label="自动压缩阈值"
                    value={thresholdPct}
                    onChange={(event) => {
                      setThresholdPct(Number(event.target.value));
                      setPolicyDirty(true);
                      setFeedback(null);
                    }}
                  />
                  <span className={`${s.badge} ${s.mono}`}>{thresholdPct}%</span>
                </div>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>保护最近消息数</span>
                    <code className={s.mono}>compression.protect_last_n</code>
                  </div>
                  <div className={s.rowSub}>压缩时原样保留最近 N 条消息不参与折叠（Core 默认 {DEFAULT_PROTECT_LAST_N}）。</div>
                </div>
                <div className={s.rowActions}>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    aria-label="保护最近消息数"
                    placeholder={String(DEFAULT_PROTECT_LAST_N)}
                    value={protectLastN}
                    onChange={(event) => {
                      setProtectLastN(event.target.value);
                      setPolicyDirty(true);
                      setFeedback(null);
                    }}
                    style={{ width: 96 }}
                  />
                </div>
              </div>
            </div>

            {feedback ? (
              <div
                className={feedback.tone === "ok" ? s.feedbackOk : s.feedbackErr}
                role={feedback.tone === "err" ? "alert" : "status"}
              >
                {feedback.text}
              </div>
            ) : null}

            <div className={s.rowActions}>
              <Button
                type="button"
                variant="solid"
                tone="accent"
                loading={patchConfig.isPending}
                onClick={() => void savePolicy()}
              >
                保存上下文策略
              </Button>
            </div>
          </section>

          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>
                  压缩摘要模型 <code className={s.mono}>auxiliary.compression</code>
                </h3>
                <p className={s.cardSub}>长对话压缩时生成摘要的模型，推荐长上下文、低成本型号。</p>
              </div>
              <span className={s.badge}>{describeAuxiliarySlot(config, "compression")}</span>
            </div>
            <AuxiliarySlotEditor taskId="compression" saveLabel="保存压缩摘要模型" />
          </section>
        </div>
      )}
    </SectionShell>
  );
}
