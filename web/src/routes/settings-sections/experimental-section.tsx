import { useExperimentalFeatures } from "@/hooks/use-feature-enabled";
import type { FeatureSpec, ReleaseChannel } from "@/lib/features";
import settingsStyles from "../settings.module.css";
import { RadioGroup, Row } from "./shared";
import s from "./experimental-section.module.css";

export interface ExperimentalSectionProps {
  /** Optional override registry for isolated testing. */
  registry?: Record<string, FeatureSpec>;
  /** Optional override test-channel flag for isolated testing. */
  testChannel?: boolean;
  /** Optional override channel label for isolated testing. */
  channel?: ReleaseChannel;
}

const TOGGLE_OPTIONS = [
  { value: "off", label: "关闭" },
  { value: "on", label: "开启" },
];

/**
 * 「设置 › 常规 › 实验性功能」单源开关区块。
 * 当当前发布渠道没有任何可见实验项时自动隐藏，不留空壳标题。
 */
export function ExperimentalSection({
  registry,
  testChannel,
  channel,
}: ExperimentalSectionProps = {}) {
  const { items, hasOverrides, setEnabled, resetAll } = useExperimentalFeatures({
    registry,
    testChannel,
    channel,
  });

  if (items.length === 0) return null;

  return (
    <section
      className={s.section}
      aria-labelledby="experimental-features-heading"
      data-testid="experimental-features-section"
    >
      <div className={s.headerRow}>
        <h3 id="experimental-features-heading" className={s.title}>
          实验性功能
        </h3>
        {hasOverrides ? (
          <button
            type="button"
            className={s.resetBtn}
            data-testid="experimental-features-reset-btn"
            onClick={() => {
              resetAll();
            }}
          >
            恢复默认
          </button>
        ) : null}
      </div>

      <div className={settingsStyles.rowGroup}>
        {items.map(({ id, spec, enabled }) => (
          <div key={id} data-testid={`experimental-feature-row-${id}`}>
            <Row
              label={spec.title}
              sub={
                <div className={s.subStack}>
                  <span className={s.labelLine}>
                    <span>{spec.description}</span>
                    {spec.betaOnly ? (
                      <span className={s.badge} data-tone="beta">
                        测试渠道
                      </span>
                    ) : null}
                    {spec.defaultOn ? (
                      <span className={s.badge}>默认开启</span>
                    ) : null}
                  </span>
                  <span className={s.revertNote}>{spec.revertNote}</span>
                </div>
              }
              right={
                <RadioGroup
                  value={enabled ? "on" : "off"}
                  options={TOGGLE_OPTIONS}
                  onChange={(value) => {
                    setEnabled(id, value === "on");
                  }}
                />
              }
            />
          </div>
        ))}
      </div>
    </section>
  );
}
