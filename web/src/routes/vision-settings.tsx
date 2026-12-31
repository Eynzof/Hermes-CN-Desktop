import { useEffect, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useNavigate } from "react-router-dom";
import { Alert, Button, LoadingState, Select } from "@hermes/shared-ui";
import { MediaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { useConfig, useModelInfo, usePatchConfig } from "@/hooks/use-config";
import { useToggleToolset, useToolsets } from "@/hooks/use-context-inventory";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { describeAuxiliarySlot } from "@/lib/auxiliary-config";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

type ImageInputMode = "auto" | "text" | "native";

export function VisionSettingsRoute() {
  const navigate = useNavigate();
  const profile = useActiveProfileName();
  const { data: config, isLoading } = useConfig();
  const { data: modelInfo } = useModelInfo();
  const { data: toolsets } = useToolsets(runtime.isBackendReady(), profile);
  const toggleToolset = useToggleToolset(profile);
  const patchConfig = usePatchConfig(profile);
  const [modeSaved, setModeSaved] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [savingMode, setSavingMode] = useState(false);
  const [togglingVision, setTogglingVision] = useState(false);
  const profileGenRef = useRef(0);
  const lastMutationGenRef = useRef({ toggle: -1, mode: -1 });

  useEffect(() => {
    profileGenRef.current += 1;
    setModeSaved(false);
    setModeError(null);
    setToggleError(null);
    setSavingMode(false);
    setTogglingVision(false);
    patchConfig.reset?.();
    toggleToolset.reset?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  const visionEnabled = toolsets?.find((item) => item.name === "vision")?.enabled ?? true;
  const rawMode = config?.agent?.image_input_mode;
  const imageInputMode: ImageInputMode =
    rawMode === "text" || rawMode === "native" ? rawMode : "auto";
  const primaryVision =
    (typeof config?.model === "object" ? config?.model?.supports_vision : undefined) ??
    modelInfo?.capabilities?.supports_vision;

  const toggleMutationMatchesGen =
    lastMutationGenRef.current.toggle === -1 ||
    lastMutationGenRef.current.toggle === profileGenRef.current;
  const modeMutationMatchesGen =
    lastMutationGenRef.current.mode === -1 ||
    lastMutationGenRef.current.mode === profileGenRef.current;
  const isTogglePending = togglingVision || (toggleMutationMatchesGen && toggleToolset.isPending);
  const isModePending = savingMode || (modeMutationMatchesGen && patchConfig.isPending);

  const handleToggleVision = () => {
    if (isTogglePending) return;
    const gen = profileGenRef.current;
    lastMutationGenRef.current.toggle = gen;
    setToggleError(null);
    setTogglingVision(true);
    const clearPending = () => {
      if (profileGenRef.current === gen) setTogglingVision(false);
    };
    toggleToolset.mutate(
      { name: "vision", enabled: !visionEnabled },
      {
        onSuccess: clearPending,
        onError: (error) => {
          clearPending();
          if (profileGenRef.current !== gen) return;
          setToggleError(formatOperationError(error, "切换图片理解工具集"));
        },
        onSettled: clearPending,
      },
    );
  };

  const handleModeChange = async (next: ImageInputMode) => {
    if (isModePending) return;
    const gen = profileGenRef.current;
    lastMutationGenRef.current.mode = gen;
    setModeSaved(false);
    setModeError(null);
    setSavingMode(true);
    try {
      await patchConfig.mutateAsync({ agent: { image_input_mode: next } });
      if (profileGenRef.current !== gen) return;
      setModeSaved(true);
    } catch (error) {
      if (profileGenRef.current !== gen) return;
      setModeError(formatOperationError(error, "保存图片输入模式"));
    } finally {
      if (profileGenRef.current === gen) setSavingMode(false);
    }
  };

  const effectiveToggleError =
    toggleError ??
    (toggleMutationMatchesGen && toggleToolset.isError
      ? formatOperationError(toggleToolset.error, "切换图片理解工具集")
      : null);
  const effectiveModeError =
    modeError ??
    (modeMutationMatchesGen && patchConfig.isError
      ? formatOperationError(patchConfig.error, "保存图片输入模式")
      : null);

  return (
    <SectionShell
      title="图片理解"
      sub="配置视觉分析模型与图片输入模式"
      tabs={<MediaHubTabs active="vision" />}
    >
      {isLoading || !config ? (
        <LoadingState variant="page" label="正在加载图片理解配置…" />
      ) : (
        <div className={s.page}>
          <PlacementSlot
            slot="vision.auxiliary"
            requireVerified
            configured={Boolean(primaryVision === true || config.auxiliary?.vision?.model)}
          />
          <Alert
            tone={
              primaryVision === true
                ? "success"
                : primaryVision === false
                  ? "warning"
                  : "neutral"
            }
            layout="inline"
            actions={(
              <Button type="button" variant="outline" size="xs" onClick={() => navigate("/models")}>
                切换主模型
              </Button>
            )}
          >
            <p>
              {primaryVision === true ? (
                <>
                  当前主模型 <code>{modelInfo?.model || "当前模型"}</code> 原生支持看图。「自动」模式下直接发原图给主模型，无需额外配置视觉模型。
                </>
              ) : primaryVision === false ? (
                <>
                  当前主模型 <code>{modelInfo?.model || "未知模型"}</code> 不支持原图输入。无需更换主模型，在下方指定一个视觉分析模型即可补齐看图能力。
                </>
              ) : (
                <>
                  暂未读取到主模型 <code>{modelInfo?.model || "当前模型"}</code> 的看图能力声明。「自动」模式下内核会按模型目录自动判定；如确认支持看图，也可在下方将图片输入模式设为「原图」。
                </>
              )}
            </p>
          </Alert>

          <section className={s.card}>
            <div>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>启用图片理解</span>
                  </div>
                  <div className={s.rowSub}>允许助手识别和理解对话中的图片与截图。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="启用图片理解工具集"
                  data-on={visionEnabled ? "true" : undefined}
                  disabled={isTogglePending}
                  aria-busy={isTogglePending || undefined}
                  onClick={handleToggleVision}
                />
              </div>
              {effectiveToggleError ? (
                <div className={s.feedbackErr} role="alert" style={{ marginTop: 8 }}>
                  {effectiveToggleError}
                </div>
              ) : null}

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>图片输入模式</span>
                  </div>
                  <div className={s.rowSub}>控制对话里的图片附件直接发给主模型，还是先经看图模型解析为文字。</div>
                </div>
                <div className={s.rowActions}>
                  <Select
                    aria-label="图片输入模式"
                    fullWidth={false}
                    value={imageInputMode}
                    disabled={isModePending}
                    onChange={(event) => void handleModeChange(event.target.value as ImageInputMode)}
                    style={{ width: 320 }}
                  >
                    <option value="auto">自动 · 主模型能看图直发，否则转视觉模型</option>
                    <option value="text">文字 · 总是先用视觉模型把图片转文字</option>
                    <option value="native">原图 · 总是直接把图片发给主模型</option>
                  </Select>
                </div>
              </div>
              {modeSaved ? (
                <div className={s.feedbackOk} role="status" style={{ marginTop: 8 }}>
                  ✓ 图片输入模式已保存
                </div>
              ) : null}
              {effectiveModeError ? (
                <div className={s.feedbackErr} role="alert" style={{ marginTop: 8 }}>
                  {effectiveModeError}
                </div>
              ) : null}
            </div>
          </section>

          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>辅助看图模型</h3>
                <p className={s.cardSub}>负责解析图片附件与浏览器截图，可复用已配置的多模态服务商或自定义地址。</p>
              </div>
              <span className={s.badge}>{describeAuxiliarySlot(config, "vision")}</span>
            </div>
            <AuxiliarySlotEditor
              taskId="vision"
              mainModelFallback={modelInfo ? { provider: modelInfo.provider, model: modelInfo.model } : undefined}
              saveLabel="保存图片理解设置"
            />
          </section>
        </div>
      )}
    </SectionShell>
  );
}
