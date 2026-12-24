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
  const switchable = total - essential.length;
  const allOn = enabled >= total;
  const allOff = enabled <= essential.length;
  return (
    <div className={s.bar}>
      <div className={s.row}>
        <strong>{off && allOff ? "内置技能已全部关闭" : `内置技能已开 ${enabled} / ${total}`}</strong>
        <span className={s.actions}>
          {off ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={() => onAction("restore")}>恢复之前的选择</Button>
          ) : null}
          {!off || !allOff ? (
            <Button size="sm" variant="outline" disabled={pending || switchable === 0} onClick={() => onAction("off")}>全部关闭</Button>
          ) : null}
          {!allOn ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => onAction("on")}>全部开启</Button>
          ) : null}
        </span>
      </div>
      <p className={s.hint}>
        {off
          ? `${allOff ? "" : `全部关闭之后，又单独打开了 ${enabled - essential.length} 个。`}以后更新带来的新内置技能也保持关闭。`
          : "只管内置技能，不影响你自己的和从市场装的技能。"}
        新对话直接生效；已经开始的对话，下一条消息起不再使用。
      </p>
      {error ? <p className={s.error} role="alert">没有保存成功：{error.message}</p> : null}
    </div>
  );
}
