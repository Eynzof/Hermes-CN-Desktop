import {
  ChatSearchIcon,
  CtrlArrowLeftIcon,
  CtrlArrowRightIcon,
  CtrlCheckIcon,
  DocFileIcon,
  DocFolderOpenIcon,
  ImQrScanIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { detectHostOS } from "@/lib/runtime";
import { getPlatformShortcuts } from "@/lib/onboarding-state";
import { IM_PLATFORM_PILLS } from "./onboarding-presets";
import s from "./onboarding-steps.module.css";

export interface StepQuickTourProps {
  replay: boolean;
  busy?: boolean;
  onBack: () => void;
  onBindImNow: () => void;
  onFinish: () => void;
}

export function StepQuickTour({
  replay,
  busy = false,
  onBack,
  onBindImNow,
  onFinish,
}: StepQuickTourProps) {
  const shortcuts = getPlatformShortcuts(detectHostOS());

  return (
    <div className={s.stepWrap} data-testid="onboarding-step-tour">
      <div className={s.stepHeader}>
        <h1>5 个最顺手的动作，30 秒上手</h1>
        <p>像用微信和文档一样自然，不需要记住任何复杂概念，随时可从顶栏「?」重温。</p>
      </div>

      <div className={s.tourGrid}>
        <article className={s.tourCard}>
          <div className={s.tourPreview} aria-hidden="true">
            <span className={s.kbd}>{shortcuts.pasteKeys[0]}</span>
            <span className={s.kbd}>{shortcuts.pasteKeys[1]}</span>
            <span className={s.previewWord}>或拖入</span>
            <span className={s.previewChip}>
              <DocFileIcon size={12} />
              <span>财报.xlsx</span>
            </span>
          </div>
          <div className={s.tourCardTitle}>
            <span className={s.tourNum}>1</span>
            <h2>直接贴截图 / 拖文件</h2>
          </div>
          <p className={s.tourCardDesc}>
            截完图直接按 {shortcuts.paste} 粘贴，或把 PDF、表格、图片拖进输入框，AI 立刻看懂并分析。
          </p>
        </article>

        <article className={s.tourCard}>
          <div className={s.tourPreview} aria-hidden="true">
            <span className={s.previewChip}>
              <DocFolderOpenIcon size={12} />
              <span>工作区 · Q4 复盘资料</span>
            </span>
            <span className={s.previewAuthorized}>
              <CtrlCheckIcon size={12} />
              <span>已授权</span>
            </span>
          </div>
          <div className={s.tourCardTitle}>
            <span className={s.tourNum}>2</span>
            <h2>选工作区改本地文件</h2>
          </div>
          <p className={s.tourCardDesc}>
            在输入框点「工作区」指定目录，AI 只在你选中的文件夹内读写修改，其他目录完全隔离。
          </p>
        </article>

        <article className={s.tourCard}>
          <div className={s.tourPreview} aria-hidden="true">
            <span className={s.kbd}>{shortcuts.searchKeys[0]}</span>
            <span className={s.kbd}>{shortcuts.searchKeys[1]}</span>
            <span className={s.previewSearch}>
              <ChatSearchIcon size={12} />
              <span>搜对话、文件、产物、功能…</span>
            </span>
          </div>
          <div className={s.tourCardTitle}>
            <span className={s.tourNum}>3</span>
            <h2>全局快搜一切</h2>
          </div>
          <p className={s.tourCardDesc}>
            任何页面按 {shortcuts.search}（{shortcuts.otherOsSearchHint}），一秒直达历史记录、本地文件、产物与全部设置。
          </p>
        </article>

        <article className={s.tourCard}>
          <div className={s.tourPreview} aria-hidden="true">
            <span className={s.previewChip}>网页</span>
            <span className={s.previewChip}>文档</span>
            <span className={s.previewChip}>图表</span>
            <span className={s.previewChip}>幻灯片</span>
          </div>
          <div className={s.tourCardTitle}>
            <span className={s.tourNum}>4</span>
            <h2>产物库所见即所得</h2>
          </div>
          <p className={s.tourCardDesc}>
            AI 生成的可视化成品自动归档进左侧「产物库」，点开即可独立预览、对比与导出。
          </p>
        </article>
      </div>

      <section className={s.imBanner} aria-labelledby="onboarding-im-banner-title">
        <div className={s.imBannerBody}>
          <div className={s.imBannerHead}>
            <span className={s.tourNum} data-solid="true">5</span>
            <h2 id="onboarding-im-banner-title">出门在外，用微信 / 飞书给电脑派活</h2>
            <span className={s.imBannerBadge}>可选 · 1 分钟</span>
          </div>
          <p className={s.imBannerDesc}>
            关掉桌面窗口它仍在后台待命，扫码绑定后，在手机聊天软件里发消息就能遥控电脑干活并回传结果。
          </p>
          <div className={s.platformRow}>
            {IM_PLATFORM_PILLS.map((platform) => (
              <span key={platform.id} className={s.platformPill}>
                <span className={s.platformDot} data-tone={platform.tone} aria-hidden="true" />
                {platform.label}
              </span>
            ))}
          </div>
        </div>

        <div className={s.imBannerAction}>
          <span className={s.qrTile} aria-hidden="true">
            <ImQrScanIcon size={28} />
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            trailingIcon={<CtrlArrowRightIcon size={12} />}
            onClick={onBindImNow}
          >
            现在扫码绑定
          </Button>
          <span className={s.imBannerHint}>也可进工作台后再绑</span>
        </div>
      </section>

      <footer className={s.stepFooter}>
        <Button
          variant="ghost"
          size="md"
          disabled={busy}
          leadingIcon={<CtrlArrowLeftIcon size={16} />}
          onClick={onBack}
        >
          上一步
        </Button>

        <Button
          variant="solid"
          tone="accent"
          size="lg"
          loading={busy}
          trailingIcon={<CtrlArrowRightIcon size={16} />}
          onClick={onFinish}
        >
          {replay ? "返回工作台" : "进入工作台，开始第一件事"}
        </Button>
      </footer>
    </div>
  );
}
