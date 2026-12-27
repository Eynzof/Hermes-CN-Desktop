import type { BundledSkillsAction, BundledSkillsStatus } from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import s from "./bundled-skills-bar.module.css";

/** 内置技能的总开关：全部关闭、恢复关闭前的选择、全部开启。每次点击只写一次配置。 */
export function BundledSkillsBar({ status, pending, error, onAction }: {
  status: BundledSkillsStatus;
  pending: boolean;
  error: Error | null;
  onAction: (action: BundledSkillsAction) => void;
}) {
  const { off, total, enabled, essential } = status;
  const requiredCount = essential.length;
  const switchable = Math.max(0, total - requiredCount);
  const extraEnabled = Math.max(0, enabled - requiredCount);
  const allOn = enabled >= total;
  const allOff = enabled <= requiredCount;
  const heading = off && allOff
    ? requiredCount > 0
      ? `仅保留 ${requiredCount} 个系统必选`
      : "内置技能已全部关闭"
    : `内置技能已开 ${enabled} / ${total}`;
  const offHint = allOff
    ? requiredCount > 0
      ? `已自动跳过 ${requiredCount} 个系统必选技能。以后更新带来的新内置技能也保持关闭。`
      : "以后更新带来的新内置技能也保持关闭。"
    : `全部关闭之后，又单独打开了 ${extraEnabled} 个${requiredCount > 0 ? `（另含 ${requiredCount} 个系统必选）` : ""}。以后更新带来的新内置技能也保持关闭。`;
  const onHint = requiredCount > 0
    ? `只管可停用的内置技能（自动跳过 ${requiredCount} 个系统必选），不影响你自己的和从市场装的技能。`
    : "只管内置技能，不影响你自己的和从市场装的技能。";
  return (
    <div className={s.bar}>
      <div className={s.row}>
        <strong>{heading}</strong>
        <span className={s.actions}>
          {off ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => onAction("restore")}>恢复之前的选择</Button>
          ) : null}
          {!off || !allOff ? (
            <Button
              size="sm"
              variant="outline"
              disabled={pending || switchable === 0}
              title={requiredCount > 0 ? `关闭其余 ${switchable} 个可停用内置技能，自动跳过 ${requiredCount} 个系统必选` : undefined}
              onClick={() => onAction("off")}
            >
              全部关闭
            </Button>
          ) : null}
          {!allOn ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => onAction("on")}>全部开启</Button>
          ) : null}
        </span>
      </div>
      <p className={s.hint}>
        {off ? offHint : onHint}
        新对话直接生效；已经开始的对话，下一条消息起不再使用。
      </p>
      {error ? <p className={s.error} role="alert">没有保存成功：{error.message}</p> : null}
    </div>
  );
}
