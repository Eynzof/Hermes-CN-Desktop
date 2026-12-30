import { useEffect } from "react";
import { useAtom } from "jotai";
import {
  AiMemoryIcon,
  CtrlArrowRightIcon,
  DocFolderOpenIcon,
  ImMobileIcon,
  NavExternalIcon,
  NavGroupsIcon,
  UiCommunityIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { openExternalUrl } from "@/lib/external-links";
import { isTelemetryEnabled, TELEMETRY_ENABLED_KEY, TELEMETRY_PRIVACY_URL } from "@/lib/telemetry";
import { isUiStoreReady, readUiValue } from "@/lib/ui-store";
import { telemetryEnabledAtom } from "@/stores/ui";
import { IM_PLATFORM_PILLS } from "./onboarding-presets";
import s from "./onboarding.module.css";

export interface StepWelcomeProps {
  backendReady: boolean;
  replay: boolean;
  onStart: () => void;
  onEnterDemo?: () => void;
  onOpenExternalConnection: () => void;
  onOpenCommunity: () => void;
}

export function StepWelcome({
  backendReady,
  replay,
  onStart,
  onEnterDemo,
  onOpenExternalConnection,
  onOpenCommunity,
}: StepWelcomeProps) {
  const [telemetryEnabled, setTelemetryEnabled] = useAtom(telemetryEnabledAtom);

  // 首次引导第 1 步将默认态即时落盘（读盘异常时不覆盖 fail-closed 状态）。
  useEffect(() => {
    if (replay || !isUiStoreReady()) return;
    if (readUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined) === undefined) {
      setTelemetryEnabled(isTelemetryEnabled());
    }
  }, [replay, setTelemetryEnabled]);

  return (
    <div className={s.welcomeWrap} data-testid="onboarding-step-welcome">
      <div className={s.welcomeHero}>
        <div className={s.heroLogoTile} aria-hidden="true">
          <HermesLogoMark size={32} />
        </div>
        <div className={s.heroBadge}>
          <span className={s.heroBadgeDot} aria-hidden="true" />
          <span>HERMES AGENT 中文社区版 · 本地 AI 代理工作台</span>
        </div>
        <h1 className={s.welcomeTitle}>不止是聊天框，而是装在电脑里的全能 AI 搭档</h1>
        <p className={s.welcomeSub}>
          帮你直接读写本地文件、沉淀可视产物、记住工作习惯，更能扫码连上微信与飞书，出门在外也能随时遥控电脑干活。
        </p>
      </div>

      <section className={s.valueFrame} aria-label="核心能力介绍">
        <div className={s.valueGrid}>
          <article className={s.valueCard}>
            <div className={s.valueCardHead}>
              <span className={s.valueIcon} aria-hidden="true">
                <DocFolderOpenIcon size={20} />
              </span>
              <div className={s.valueHeading}>
                <h2>真能动手干活</h2>
                <span>从聊天到真正交付成果</span>
              </div>
            </div>
            <p className={s.valueDesc}>
              在指定的默认工作目录内读写本地文件、整理资料并执行任务，高风险命令与改写操作受审批模式控制；生成的网页、报告、图表与幻灯片自动存入「产物库」，随时打开独立预览。
            </p>
            <div className={s.tagRow}>
              <span className={s.tag}>读写本地文件</span>
              <span className={s.tag}>产物库实时预览</span>
              <span className={s.tag}>高风险操作审批</span>
            </div>
          </article>

          <article className={s.valueCard}>
            <div className={s.valueCardHead}>
              <span className={s.valueIcon} aria-hidden="true">
                <AiMemoryIcon size={20} />
              </span>
              <div className={s.valueHeading}>
                <h2>越用越懂你</h2>
                <span>告别每次从零交代背景</span>
              </div>
            </div>
            <p className={s.valueDesc}>
              内置「长期记忆」与可插拔「技能库」，自动沉淀你的表达偏好、项目背景与常用工作流，用得越久配合越默契。
            </p>
            <div className={s.tagRow}>
              <span className={s.tag}>长期记忆</span>
              <span className={s.tag}>技能库扩展</span>
              <span className={s.tag}>越用越顺手</span>
            </div>
          </article>

          <article className={s.valueCard}>
            <div className={s.valueCardHead}>
              <span className={s.valueIcon} aria-hidden="true">
                <NavGroupsIcon size={20} />
              </span>
              <div className={s.valueHeading}>
                <h2>多角色协作</h2>
                <span>一人拥有一支 AI 团队</span>
              </div>
            </div>
            <p className={s.valueDesc}>
              按场景组建「备忘官 / 财务官 / 调研专家」等专属智能体，拉群 @ 分工协作，所有复杂任务进度在「看板」一目了然。
            </p>
            <div className={s.tagRow}>
              <span className={s.tag}>专属智能体</span>
              <span className={s.tag}>群聊 @ 协作</span>
              <span className={s.tag}>任务看板追踪</span>
            </div>
          </article>

          <article className={s.valueCard} data-highlight="true">
            <span className={s.highlightBadge}>核心亮点</span>
            <div className={s.valueCardHead}>
              <span className={s.valueIcon} data-solid="true" aria-hidden="true">
                <ImMobileIcon size={20} />
              </span>
              <div className={s.valueHeading}>
                <h2>手机随时遥控电脑</h2>
                <span>合上窗口仍在后台常驻待命</span>
              </div>
            </div>
            <p className={s.valueDesc}>
              扫码绑定常用聊天软件。关掉桌面窗口它仍在后台运行，你在外面发一条
              <strong>微信或飞书</strong>，家里或公司的电脑立刻帮你干活并回传结果。
            </p>
            <div className={s.platformRow}>
              {IM_PLATFORM_PILLS.map((platform) => (
                <span key={platform.id} className={s.platformPill}>
                  <span className={s.platformDot} data-tone={platform.tone} aria-hidden="true" />
                  {platform.label}
                </span>
              ))}
            </div>
          </article>
        </div>
      </section>

      <div className={s.welcomeCta}>
        <div className={s.welcomeCtaRow}>
          <Button
            variant="solid"
            tone="accent"
            size="lg"
            className={s.primaryCtaBtn}
            trailingIcon={<CtrlArrowRightIcon size={16} />}
            onClick={onStart}
          >
            {replay ? "继续查看模型配置" : "开始 2 分钟上手设置"}
          </Button>
          {onEnterDemo ? (
            <Button
              variant="outline"
              size="lg"
              className={s.secondaryCtaBtn}
              data-testid="onboarding-enter-demo-btn"
              onClick={onEnterDemo}
            >
              先逛逛演示模式
            </Button>
          ) : null}
        </div>
        {onEnterDemo ? (
          <span className={s.demoHint}>免配模型，30 秒看研发、周报、配图与多智能体完整形态</span>
        ) : null}

        <div className={s.engineStatus} data-ready={backendReady ? "true" : "false"} role="status">
          <span className={s.engineDot} aria-hidden="true" />
          <span>
            {backendReady
              ? "本地引擎已在后台自动就绪 · 全程无需任何命令行操作"
              : "正在准备本地引擎，你可以先浏览功能…"}
          </span>
        </div>

        <div className={s.telemetryBar} data-testid="onboarding-telemetry-notice">
          <label className={s.telemetryToggleLabel}>
            <input
              type="checkbox"
              className={s.telemetryCheckbox}
              data-testid="onboarding-telemetry-toggle"
              checked={telemetryEnabled}
              onChange={(event) => setTelemetryEnabled(event.target.checked)}
            />
            <span className={s.telemetryText}>
              允许匿名使用统计（仅记录版本、系统类型、语言与聚合用量，包含按月轮换的随机匿名设备标识，不收集聊天内容、文件与密钥；可随时在「高级 → 偏好设置 → 安全与隐私」修改）。
            </span>
          </label>
          <button
            type="button"
            className={s.inlineLinkBtn}
            onClick={() => void openExternalUrl(TELEMETRY_PRIVACY_URL)}
          >
            隐私说明
          </button>
        </div>
      </div>

      <footer className={s.welcomeFooter}>
        <div className={s.externalHint}>
          <span>已有外部或远程部署的 Hermes？</span>
          <button
            type="button"
            className={s.inlineLinkBtn}
            onClick={onOpenExternalConnection}
          >
            <span>连接外部内核</span>
            <CtrlArrowRightIcon size={12} aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          className={s.communityLinkBtn}
          onClick={onOpenCommunity}
        >
          <UiCommunityIcon size={16} aria-hidden="true" />
          <span>遇到问题？加入中文社区交流群</span>
          <NavExternalIcon size={12} aria-hidden="true" />
        </button>
      </footer>
    </div>
  );
}
