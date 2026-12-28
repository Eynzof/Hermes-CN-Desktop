import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "jotai";
import { Button, Input, LoadingState, Select } from "@hermes/shared-ui";
import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { useConfig, useConfigSchema, usePatchConfig } from "@/hooks/use-config";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { describeAuxiliarySlot } from "@/lib/auxiliary-config";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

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
  const { data: config, isLoading } = useConfig(true, profile);
  const { data: schema } = useConfigSchema();
  const patchConfig = usePatchConfig(profile);

  const savedEngine =
    typeof config?.context?.engine === "string" && config.context.engine.trim()
      ? config.context.engine.trim()
      : "builtin";
  const rawThreshold = config?.compression?.threshold;
  const savedThresholdPct =
    typeof rawThreshold === "number" && Number.isFinite(rawThreshold)
      ? Math.round(rawThreshold <= 1 ? rawThreshold * 100 : rawThreshold)
      : 80;
  const savedProtectLastN =
    typeof config?.compression?.protect_last_n === "number"
      ? String(config.compression.protect_last_n)
      : String(DEFAULT_PROTECT_LAST_N);

  const [engine, setEngine] = useState(savedEngine);
  const [thresholdPct, setThresholdPct] = useState(savedThresholdPct);
  const [protectLastN, setProtectLastN] = useState(savedProtectLastN);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    setEngine(savedEngine);
    setThresholdPct(savedThresholdPct);
    setProtectLastN(savedProtectLastN);
  }, [savedEngine, savedProtectLastN, savedThresholdPct]);

  const schemaEngineOptions = schema?.fields?.["context.engine"]?.options;
  const engineOptions = Array.from(
    new Set(["builtin", ...(schemaEngineOptions ?? []), engine].filter(Boolean)),
  );

  const savePolicy = async () => {
    setFeedback(null);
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
    try {
      await patchConfig.mutateAsync({
        context: { engine },
        compression: {
          threshold: Number((clampedPct / 100).toFixed(2)),
          protect_last_n: parsedProtect,
        },
      });
      if (!isScopeActive(startGen)) return;
      setFeedback({ tone: "ok", text: "上下文压缩策略已保存。" });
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
                <h3 className={s.cardTitle}>上下文压缩引擎与策略</h3>
                <p className={s.cardSub}>
                  按当前档案保存上下文压缩引擎与触发阈值；外部引擎不可用时内核会自动回退内置引擎。
                </p>
              </div>
              <span className={s.badge} data-tone="ok">
                当前配置：{engine === "builtin" ? "内置引擎" : engine}
              </span>
            </div>

            <div>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>上下文压缩引擎</span>
                    <code className={s.mono}>context.engine</code>
                  </div>
                  <div className={s.rowSub}>控制长对话达到阈值时负责摘要与压缩的引擎实现。</div>
                </div>
                <Select
                  aria-label="上下文压缩引擎"
                  value={engine}
                  onChange={(event) => {
                    setEngine(event.target.value);
                    setFeedback(null);
                  }}
                  style={{ width: 240 }}
                >
                  {engineOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt === "builtin" ? "内置上下文压缩引擎（默认）" : opt}
                    </option>
                  ))}
                </Select>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>自动压缩阈值</span>
                    <code className={s.mono}>compression.threshold</code>
                  </div>
                  <div className={s.rowSub}>对话占用达到有效上下文窗口该比例时触发摘要压缩。</div>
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
                  <div className={s.rowSub}>压缩时原样保留最近 N 条消息不参与折叠。</div>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  aria-label="保护最近消息数"
                  placeholder={String(DEFAULT_PROTECT_LAST_N)}
                  value={protectLastN}
                  onChange={(event) => {
                    setProtectLastN(event.target.value);
                    setFeedback(null);
                  }}
                  style={{ width: 96 }}
                />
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
