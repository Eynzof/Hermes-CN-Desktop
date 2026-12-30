import { useState } from "react";
import { Link } from "react-router-dom";
import { AiVoiceIcon, ImRefreshIcon, NavExternalIcon } from "@hermes/icons";
import { Switch } from "@hermes/shared-ui";
import { isBundledOnlyPluginMode } from "@/components/plugins/plugin-model";
import { isDemoMode } from "@/demo/flag";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { usePluginsCatalog, usePluginsHub } from "@/hooks/use-plugins";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { IM_PLATFORM_LABELS, type ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import s from "../im-onboarding.module.css";
import c from "./im-cards.module.css";
import { textFromError, type GatewayStartControl } from "./shared";

const DINGTALK_FILES_TEXT = "xlsx、pdf、zip、rar、doc、docx";

function readPlatformStreamingEnabled(
  config: Record<string, unknown> | undefined,
  platform: "feishu" | "wecom" | "dingtalk" | "telegram",
): boolean {
  const streaming = config?.streaming as Record<string, unknown> | undefined;
  const globalEnabled = Boolean(streaming?.enabled) && streaming?.transport !== "off";
  if (!globalEnabled) return false;
  const display = config?.display as Record<string, unknown> | undefined;
  const platforms = display?.platforms as Record<string, Record<string, unknown> | undefined> | undefined;
  const override = platforms?.[platform]?.streaming;
  return override === undefined || override === null ? true : Boolean(override);
}

function readDingtalkCardTemplateId(config: Record<string, unknown> | undefined): string {
  const platforms = config?.platforms as Record<string, Record<string, unknown> | undefined> | undefined;
  const extra = platforms?.dingtalk?.extra as Record<string, unknown> | undefined;
  const raw = extra?.card_template_id;
  return typeof raw === "string" ? raw.trim() : "";
}

function readVoiceSummary(config: Record<string, unknown> | undefined, platformLabel: string): {
  title: string;
  detail: string;
} {
  const stt = config?.stt as Record<string, unknown> | undefined;
  const voice = config?.voice as Record<string, unknown> | undefined;
  const sttEnabled = stt?.enabled !== false;
  const autoTts = Boolean(voice?.auto_tts);
  if (!sttEnabled) {
    return {
      title: "语音识别未开启",
      detail: `可在语音设置中开启语音转文字；开启后在${platformLabel}对话发送 /voice on 可启用语音回复。`,
    };
  }
  if (autoTts) {
    return {
      title: "语音对话已就绪（自动语音回复已开）",
      detail: `发给机器人的语音自动转文字，回复会附带语音；发送 /voice off 可切回文字回复。`,
    };
  }
  return {
    title: "语音对话已就绪",
    detail: `发给机器人的语音自动转文字；在${platformLabel}对话中发送 /voice on 可开启语音回复。`,
  };
}

export interface PlatformEnhancementsCardProps {
  platform: ImOnboardingPlatform;
  gatewayStart: GatewayStartControl;
}

function FeishuCard2Tile() {
  const hubQuery = usePluginsHub();
  const runtimeInfoQuery = useRuntimeInfo();

  const bundledOnly = isBundledOnlyPluginMode({
    demoMode: isDemoMode(),
    platform: runtime.platform,
    managedConnection: runtime.isManaged(),
    runtimeInfo: runtimeInfoQuery.data ?? null,
    hub: hubQuery.data,
  });

  const feishuCard2Installed = Boolean(
    hubQuery.data?.plugins?.some(
      (row) => row.name === "feishu-card2" || row.catalog_name === "feishu-card2",
    ),
  );
  const bundleDetectionPending =
    hubQuery.isLoading ||
    (runtime.platform === "tauri" && runtime.isManaged() && runtimeInfoQuery.isLoading);
  const catalogQuery = usePluginsCatalog(
    !bundleDetectionPending && !bundledOnly && !feishuCard2Installed,
  );
  const feishuCard2InCatalog = Boolean(
    catalogQuery.data?.entries?.some((entry) => entry.name === "feishu-card2"),
  );

  return (
    <div className={c.featureTile}>
      <div className={c.featureTileTop}>
        <span className={c.featureTileTitle}>飞书流式卡片 2.0</span>
        {feishuCard2Installed ? (
          <span className={s.statusPill} data-tone="ok">已安装</span>
        ) : !bundledOnly && feishuCard2InCatalog ? (
          <Link className={s.linkText} to="/plugins">
            <span>前往目录</span>
            <NavExternalIcon size={12} aria-hidden="true" />
          </Link>
        ) : (
          <span className={s.statusPill} data-tone="info">即将预装</span>
        )}
      </div>
      <p className={c.featureTileDesc}>
        基于 CardKit 的打字机卡片、折叠思考与工具时间线（社区插件 <code>feishu-card2</code>
        {feishuCard2Installed
          ? "，可在插件中心管理"
          : !bundledOnly && feishuCard2InCatalog
            ? "，可在插件目录查看安装"
            : "，待内核预装后开启"}
        ）。
      </p>
    </div>
  );
}

export function PlatformEnhancementsCard({
  platform,
  gatewayStart,
}: PlatformEnhancementsCardProps) {
  const isRemote = runtime.isRemote();
  const label = IM_PLATFORM_LABELS[platform];
  const configQuery = useConfig();
  const patchConfig = usePatchConfig();

  const [restartPrompt, setRestartPrompt] = useState(false);
  const [patchError, setPatchError] = useState<string | null>(null);

  const config = configQuery.data as Record<string, unknown> | undefined;

  const handleToggleStreaming = async (
    targetPlatform: "feishu" | "wecom" | "dingtalk" | "telegram",
    next: boolean,
  ) => {
    if (isRemote) return;
    setPatchError(null);
    const currentStreaming = config?.streaming as Record<string, unknown> | undefined;
    const patch = next
      ? {
          streaming: {
            enabled: true,
            ...(currentStreaming?.transport === "off" ? { transport: "auto" } : {}),
          },
          display: {
            platforms: {
              [targetPlatform]: { streaming: true },
            },
          },
        }
      : {
          display: {
            platforms: {
              [targetPlatform]: { streaming: false },
            },
          },
        };
    try {
      await patchConfig.mutateAsync(patch);
      setRestartPrompt(true);
    } catch (error) {
      setPatchError(textFromError(error) ?? "保存流式设置失败，请稍后重试。");
    }
  };

  const titleByPlatform: Record<ImOnboardingPlatform, string> = {
    feishu: "飞书体验增强与插件",
    weixin: "微信体验与运行边界",
    dingtalk: "钉钉体验增强与运行边界",
    wecom: "企业微信体验增强与运行边界",
    qqbot: "QQ 体验与运行边界",
    telegram: "Telegram 体验增强与运行边界",
  };

  const voice = readVoiceSummary(config, label);
  const dingtalkCardTemplate = platform === "dingtalk" ? readDingtalkCardTemplateId(config) : "";

  return (
    <section
      className={`${s.card} ${s.cardCompact}`}
      aria-label={titleByPlatform[platform]}
    >
      <div className={s.cardHead}>
        <div className={s.cardTitleGroup}>
          <h2 className={s.cardTitle}>{titleByPlatform[platform]}</h2>
        </div>
        <Link className={s.linkText} to="/plugins">
          <span>插件中心</span>
          <NavExternalIcon size={12} aria-hidden="true" />
        </Link>
      </div>

      {platform === "feishu" ? (
        <div className={c.featureGrid3}>
          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>流式回复（消息编辑）</span>
              <Switch
                aria-label="流式回复（消息编辑）"
                checked={readPlatformStreamingEnabled(config, "feishu")}
                disabled={isRemote || patchConfig.isPending}
                onCheckedChange={(checked) => void handleToggleStreaming("feishu", checked)}
              />
            </div>
            <p className={c.featureTileDesc}>
              回复边生成边更新当前消息，长回答无需干等；开关变更需重启网关生效。
            </p>
          </div>

          <FeishuCard2Tile />

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>交互卡片与飞书文档工具</span>
              <span className={s.statusPill} data-tone="ok">内置已启用</span>
            </div>
            <p className={c.featureTileDesc}>
              已自动加载文档读取与云盘评论工具（5 项）及审批卡片；点击按钮需后台开启{" "}
              <code>card.action.trigger</code> 回调。
            </p>
          </div>
        </div>
      ) : platform === "wecom" ? (
        <div className={c.featureGrid3}>
          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>原生流式回复</span>
              <Switch
                aria-label="原生流式回复"
                checked={readPlatformStreamingEnabled(config, "wecom")}
                disabled={isRemote || patchConfig.isPending}
                onCheckedChange={(checked) => void handleToggleStreaming("wecom", checked)}
              />
            </div>
            <p className={c.featureTileDesc}>
              基于企业微信智能机器人原生流式通道边生成边刷新；开关变更需重启网关生效。
            </p>
          </div>

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>单连接限制（切勿多端同挂）</span>
              <span className={s.statusPill} data-tone="warn">单连接</span>
            </div>
            <p className={c.featureTileDesc}>
              同一 Bot ID 同时只允许一条长连接；请勿在其他电脑或 CLI 同时挂载，避免连接被顶下线。
            </p>
          </div>

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>媒体与文件上限</span>
              <span className={s.statusPill} data-tone="ok">内置已启用</span>
            </div>
            <p className={c.featureTileDesc}>
              支持文字、Markdown、图片 ≤ 10MB、文件 ≤ 20MB、MP4 视频 ≤ 10MB（语音需 AMR 格式）。
            </p>
          </div>
        </div>
      ) : platform === "weixin" ? (
        <div className={c.featureGrid2}>
          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>输入中提示与完整回复</span>
              <span className={s.statusPill} data-tone="ok">内置已启用</span>
            </div>
            <p className={c.featureTileDesc}>
              思考时自动显示微信「正在输入」状态；微信暂不支持改写已发消息，回复生成完毕后一次性发送。
            </p>
          </div>

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>媒体收发与会话保活</span>
              <span className={s.statusPill} data-tone="ok">正常运行</span>
            </div>
            <p className={c.featureTileDesc}>
              支持图片、文档、视频与语音加密收发；若长时间未互动导致登录态过期，点击顶部「重新扫码」即可恢复。
            </p>
          </div>
        </div>
      ) : platform === "dingtalk" ? (
        <div className={c.featureGrid2}>
          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>AI Card 流式回复</span>
              {dingtalkCardTemplate ? (
                <Switch
                  aria-label="AI Card 流式回复"
                  checked={readPlatformStreamingEnabled(config, "dingtalk")}
                  disabled={isRemote || patchConfig.isPending}
                  onCheckedChange={(checked) => void handleToggleStreaming("dingtalk", checked)}
                />
              ) : (
                <span className={s.statusPill} data-tone="idle">默认 Markdown</span>
              )}
            </div>
            <p className={c.featureTileDesc}>
              {dingtalkCardTemplate
                ? "已配置 AI Card 模板，可开启流式卡片刷新；开关变更需重启网关生效。"
                : "当前使用标准 Markdown 完整回复；如需 AI Card 流式回复，需先在钉钉卡片平台配置 card_template_id。"}
            </p>
          </div>

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>表情回应与文件格式</span>
              <span className={s.statusPill} data-tone="ok">内置已启用</span>
            </div>
            <p className={c.featureTileDesc}>
              处理完成后自动添加表情回应；支持文字、图片、MP4 视频及 {DINGTALK_FILES_TEXT} 文件。
            </p>
          </div>
        </div>
      ) : platform === "telegram" ? (
        <div className={c.featureGrid3}>
          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>流式回复（消息实时刷新）</span>
              <Switch
                aria-label="流式回复（消息实时刷新）"
                checked={readPlatformStreamingEnabled(config, "telegram")}
                disabled={isRemote || patchConfig.isPending}
                onCheckedChange={(checked) => void handleToggleStreaming("telegram", checked)}
              />
            </div>
            <p className={c.featureTileDesc}>
              回复边生成边刷新当前消息，长回答无需干等；开关变更需重启网关生效。
            </p>
          </div>

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>话题群组与内联按钮</span>
              <span className={s.statusPill} data-tone="ok">内置已启用</span>
            </div>
            <p className={c.featureTileDesc}>
              支持超级群话题路由、图片文件收发、斜杠命令与高风险命令内联审批按钮。
            </p>
          </div>

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>代理与网络容灾</span>
              <span className={s.statusPill} data-tone="ok">支持专属代理</span>
            </div>
            <p className={c.featureTileDesc}>
              默认沿用全局网络代理，也支持单独配置专属代理；未配代理时自动启用备用连接通道。
            </p>
          </div>
        </div>
      ) : (
        <div className={c.featureGrid2}>
          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>输入中提示与纯文本自动降级</span>
              <span className={s.statusPill} data-tone="ok">内置已启用</span>
            </div>
            <p className={c.featureTileDesc}>
              思考时发送 60 秒「正在输入」状态；自动兼容纯文本，免 Markdown 模板权限，无需额外申请开关。
            </p>
          </div>

          <div className={c.featureTile}>
            <div className={c.featureTileTop}>
              <span className={c.featureTileTitle}>内联审批按钮与语音转写</span>
              <span className={s.statusPill} data-tone="ok">内置已启用</span>
            </div>
            <p className={c.featureTileDesc}>
              支持沙箱测试号与内联审批按钮、原生媒体收发，以及内置语音消息自动转写（默认 GLM-ASR）。
            </p>
          </div>
        </div>
      )}

      {restartPrompt ? (
        <div className={s.inlineNotice} data-tone="warn" role="status">
          <span>流式回复设置已保存，重启网关后生效。</span>
          {!isRemote ? (
            <button
              type="button"
              className={`${s.btn} ${s.btnSm} ${s.primary}`}
              disabled={gatewayStart.busy}
              onClick={() => {
                gatewayStart.onStart();
                setRestartPrompt(false);
              }}
            >
              <ImRefreshIcon size={12} aria-hidden="true" />
              <span>{gatewayStart.busy ? "重启中…" : "立即重启网关"}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {patchError ? (
        <div className={s.inlineError} role="alert">
          {patchError}
        </div>
      ) : null}

      <div className={c.voiceStrip}>
        <div className={c.voiceStripLeft}>
          <AiVoiceIcon size={16} aria-hidden="true" />
          <span>
            <strong>{voice.title}</strong> · {voice.detail.split("/voice").map((part, idx) =>
              idx === 0 ? part : (
                <span key={idx}>
                  <code>/voice{part.startsWith(" on") ? " on" : part.startsWith(" off") ? " off" : ""}</code>
                  {part.replace(/^ (on|off)/, "")}
                </span>
              ),
            )}
          </span>
        </div>
        <Link className={s.linkText} to="/voice">
          <span>语音设置</span>
          <NavExternalIcon size={12} aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
