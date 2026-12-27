import type { CSSProperties, ReactNode } from "react";
import { useAtom } from "jotai";
import { useTheme, type ThemeConfig } from "@hermes/shared-ui";
import { interfaceScaleOptions } from "@/lib/interface-scale";
import {
  CONVERSATION_FONT_SIZE_OPTIONS,
  conversationFontSizeAtom,
  type ConversationFontSizeMode,
} from "@/stores/ui";
import s from "../settings.module.css";
import { RadioGroup, type SettingsSectionProps } from "./shared";

export function ThemeSection({ showHeading = true }: SettingsSectionProps) {
  const { config, update } = useTheme();
  const [conversationFontSize, setConversationFontSize] = useAtom(conversationFontSizeAtom);
  const activeFontSizeOption =
    CONVERSATION_FONT_SIZE_OPTIONS.find((option) => option.value === conversationFontSize)
    ?? CONVERSATION_FONT_SIZE_OPTIONS[1];

  return (
    <div>
      {showHeading && <h2 className={s.heading}>主题</h2>}
      <div className={s.appearancePanel}>
        <div className={s.appearanceHeader}>
          <div className={s.appearanceHeaderText}>
            <h3>界面外观</h3>
            <p>默认的社区主题以黑白灰为主，其他主题也可以继续使用。</p>
          </div>
        </div>

        <AppearanceRow
          label="主题"
          sub="重点维护「社区浅色」与「社区深色」双主题；其余 4 套皮肤已冻结维护，仅作兼容保留。"
          right={
            <ThemeSkinPicker
              value={config.theme}
              onChange={(theme) => update({ theme })}
            />
          }
        />
        <AppearanceRow
          label="界面缩放"
          sub="整体放大或缩小界面，文字、间距和图标一起缩放，适合高分屏或 4K 显示器。默认 100%。"
          right={
            <RadioGroup value={config.scale} options={interfaceScaleOptions} onChange={(v) => update({ scale: v as ThemeConfig["scale"] })} />
          }
        />
        <AppearanceRow
          label="密度"
          sub="调整列表和卡片的上下间距。默认为“舒适”。"
          right={
            <RadioGroup value={config.density} options={[{ value: "compact", label: "紧凑" }, { value: "comfortable", label: "舒适" }]} onChange={(v) => update({ density: v as ThemeConfig["density"] })} />
          }
        />
        <AppearanceRow
          label="对话字号"
          sub="只调整对话正文的字号，代码块、工具日志和输入框不受影响。"
          right={
            <div className={s.fontSizeControlStack}>
              <RadioGroup
                value={conversationFontSize}
                options={CONVERSATION_FONT_SIZE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                onChange={(v) => setConversationFontSize(v as ConversationFontSizeMode)}
              />
              <p
                className={s.fontSizePreview}
                style={{
                  fontSize: activeFontSizeOption.fontSize,
                  lineHeight: activeFontSizeOption.lineHeight,
                }}
              >
                预览：这是一段对话正文示例，调节上方档位可实时感受阅读节奏。
              </p>
            </div>
          }
        />
      </div>
    </div>
  );
}

const THEME_SKINS: Array<{
  value: ThemeConfig["theme"];
  label: string;
  sub: string;
  chrome: string;
  canvas: string;
  pane: string;
  soft: string;
  text: string;
  accent: string;
}> = [
  {
    value: "light",
    label: "浅色",
    sub: "明亮柔和",
    chrome: "#f5f2ec",
    canvas: "#fbfaf7",
    pane: "#ffffff",
    soft: "#ede8df",
    text: "#232120",
    accent: "#ff7a3d",
  },
  {
    value: "light-modern",
    label: "社区浅色",
    sub: "左灰右白 · 清爽中性",
    chrome: "#f5f5f6",
    canvas: "#ffffff",
    pane: "#ffffff",
    soft: "#ebedf0",
    text: "#18181b",
    accent: "#18181b",
  },
  {
    value: "dark",
    label: "经典深色",
    sub: "暖墨颗粒",
    chrome: "#0a0908",
    canvas: "#11100e",
    pane: "#1c1a17",
    soft: "#2a2724",
    text: "#faf7f0",
    accent: "#ff7a3d",
  },
  {
    value: "dark-modern",
    label: "社区深色",
    sub: "炭黑与暖白",
    chrome: "#0a0a0a",
    canvas: "#111111",
    pane: "#181818",
    soft: "#262626",
    text: "#f1f1ef",
    accent: "#f1f1ef",
  },
  {
    value: "dracula",
    label: "Dracula",
    sub: "紫粉高对比",
    chrome: "#21222c",
    canvas: "#282a36",
    pane: "#343746",
    soft: "#44475a",
    text: "#f8f8f2",
    accent: "#bd93f9",
  },
  {
    value: "catppuccin-mocha",
    label: "Catppuccin Mocha",
    sub: "柔和蓝灰",
    chrome: "#181825",
    canvas: "#1e1e2e",
    pane: "#262637",
    soft: "#313244",
    text: "#cdd6f4",
    accent: "#cba6f7",
  },
];

function AppearanceRow({
  label,
  sub,
  right,
  meta,
}: {
  label: string;
  sub: string;
  right: ReactNode;
  meta?: string;
}) {
  return (
    <div className={s.appearanceRow}>
      <div className={s.appearanceRowText}>
        <div className={s.appearanceRowLabel}>{label}</div>
        <div className={s.appearanceRowSub}>{sub}</div>
      </div>
      <div className={s.appearanceRowControl}>{right}</div>
      {meta ? <div className={s.appearanceRowMeta}>{meta}</div> : null}
    </div>
  );
}

function ThemeSkinPicker({
  value,
  onChange,
}: {
  value: ThemeConfig["theme"];
  onChange: (theme: ThemeConfig["theme"]) => void;
}) {
  return (
    <div className={s.skinPicker} role="radiogroup" aria-label="主题皮肤">
      {THEME_SKINS.map((skin) => {
        const active = skin.value === value;
        const style = {
          "--skin-chrome": skin.chrome,
          "--skin-canvas": skin.canvas,
          "--skin-pane": skin.pane,
          "--skin-soft": skin.soft,
          "--skin-text": skin.text,
          "--skin-accent": skin.accent,
        } as CSSProperties;
        return (
          <button
            key={skin.value}
            type="button"
            className={s.skinCard}
            style={style}
            role="radio"
            aria-checked={active}
            data-active={active ? "true" : undefined}
            data-tier={skin.value === "light-modern" || skin.value === "dark-modern" ? "primary" : "frozen"}
            onClick={() => onChange(skin.value)}
          >
            <span className={s.skinPreview} aria-hidden="true">
              <span className={s.skinPreviewTop}>
                <span className={s.skinPreviewDot} />
                <span className={s.skinPreviewPill} />
              </span>
              <span className={s.skinPreviewMain}>
                <span className={s.skinPreviewRail}>
                  <span />
                  <span />
                </span>
                <span className={s.skinPreviewCanvas}>
                  <span className={s.skinPreviewCard}>
                    <span className={s.skinPreviewLine} />
                    <span className={s.skinPreviewLineShort} />
                  </span>
                  <span className={s.skinPreviewAccent} />
                </span>
              </span>
            </span>
            <span className={s.skinCopy}>
              <span className={s.skinTitle}>{skin.label}</span>
              <span className={s.skinSub}>{skin.sub}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
