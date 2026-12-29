import { Button, Select } from "@hermes/shared-ui";
import { useCronDeliveryTargets } from "@/hooks/use-cron";
import s from "@/routes/cron.module.css";

const labels = new Map([
  ["local", "仅保存在本地"], ["feishu", "飞书"], ["weixin", "微信"], ["email", "Email"],
  ["dingtalk", "钉钉"], ["wecom", "企业微信"], ["qqbot", "QQ"], ["qq", "QQ"], ["telegram", "Telegram"],
]);
const legacyTargets = ["local", "feishu", "weixin", "email"];

export function deliveryLabel(id: string, name?: string) {
  return labels.get(id || "local") ?? (name || id);
}

interface DeliveryTargetProps {
  profile: string;
  value: string;
  onChange: (id: string) => void;
}

export function DeliveryTarget({ profile, value, onChange }: DeliveryTargetProps) {
  const { data, isLoading, isError, refetch } = useCronDeliveryTargets(profile);
  // null is the old endpoint fallback. Undefined means still loading or failed.
  const options = data?.map(target => ({
    id: target.id,
    name: deliveryLabel(target.id, target.name),
    missingHome: !target.home_target_set && target.id !== "local",
  })) ?? (data === null ? legacyTargets : ["local"]).map(id => ({ id, name: deliveryLabel(id), missingHome: false }));
  // A stored value may be an explicit chat id or a list of recipients. Never
  // display "local" in its place or silently rewrite it when editing other fields.
  const custom = !options.some(option => option.id === value);
  return (
    <div className={s.field}>
      <span className={s.fieldLabel}>发送目标</span>
      <Select aria-label="发送目标" value={value} disabled={isLoading} onChange={event => onChange(event.target.value)}>
        {custom && <option value={value}>{deliveryLabel(value)}（当前设置）</option>}
        {options.map(({ id, name, missingHome }) => (
          <option key={id} value={id} disabled={missingHome}>
            {name}{missingHome ? "（未设置默认会话）" : ""}
          </option>
        ))}
      </Select>
      {isLoading && <small className={s.fieldHint}>正在加载发送目标…</small>}
      {isError && (
        <div role="alert" className={s.inlineErrorRow}>
          <span>加载发送目标失败。</span>
          <Button variant="outline" size="xs" onClick={() => void refetch()}>重试</Button>
        </div>
      )}
    </div>
  );
}
