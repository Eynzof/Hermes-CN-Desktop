import type { GroupRoutingMode } from "@hermes/protocol";
import { Select } from "@hermes/shared-ui";
import { ROUTING_LABELS } from "@/lib/group-chat/labels";
import s from "./group-chat.module.css";

const DISPLAY_ORDER: readonly GroupRoutingMode[] = ["everyone", "auto", "lead"];

interface RoutingPickerProps {
  value: GroupRoutingMode;
  onChange: (value: GroupRoutingMode) => void;
  leadOptions: Array<{ id: string; label: string }>;
  lead: string;
  onLeadChange: (id: string) => void;
  /** 内核支持的模式；旧内核只有 everyone / lead。 */
  modes?: readonly string[] | null;
  disabled?: boolean;
}

/** 没 @ 人的消息由谁回答。 */
export function RoutingPicker({ value, onChange, leadOptions, lead, onLeadChange, modes, disabled }: RoutingPickerProps) {
  const available = DISPLAY_ORDER.filter((mode) => !modes || modes.includes(mode));
  return (
    <div className={s.field}>
      <span className={s.fieldLabel}>没 @ 人时谁来回答</span>
      <div className={s.radioList} role="radiogroup" aria-label="没 @ 人时谁来回答">
        {available.map((mode) => (
          <label key={mode} className={s.radioOption} data-checked={value === mode || undefined}>
            <input
              type="radio"
              name="group-routing"
              checked={value === mode}
              disabled={disabled}
              onChange={() => onChange(mode)}
            />
            <span className={s.radioOptionBody}>
              <span className={s.radioOptionTitle}>{ROUTING_LABELS[mode].title}</span>
              <small>{ROUTING_LABELS[mode].hint}</small>
            </span>
          </label>
        ))}
      </div>
      {value === "lead" ? (
        <label className={s.leadRow}>
          <span className={s.leadLabel}>组长</span>
          <Select
            className={s.select}
            value={lead}
            disabled={disabled || leadOptions.length === 0}
            onChange={(event) => onLeadChange(event.target.value)}
          >
            {leadOptions.length === 0 ? <option value="">先选择成员</option> : null}
            {leadOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      <span className={s.fieldHint}>@ 某个成员时只有被 @ 的人回答；@all 是所有人。</span>
    </div>
  );
}
