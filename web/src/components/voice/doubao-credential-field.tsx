import { ChatDeleteIcon, UiEyeIcon, UiEyeOffIcon } from "@hermes/icons";
import { Button, IconButton, LoadingIndicator } from "@hermes/shared-ui";
import s from "./doubao-config-drawer.module.css";

export interface DoubaoCredentialFieldProps {
  id: string;
  label: string;
  statusLabel: string;
  statusTestId: string;
  value: string;
  placeholder: string;
  configured: boolean;
  localVisible: boolean;
  revealedValue: string | null;
  revealedTestId: string;
  revealing: boolean;
  clearing: boolean;
  busy: boolean;
  eyeAriaLabel: string;
  eyeTitleShow: string;
  eyeTitleHide: string;
  clearLabel: string;
  clearTestId: string;
  onChange: (value: string) => void;
  onToggleEye: () => void;
  onClear: () => void;
}

export function DoubaoCredentialField({
  id,
  label,
  statusLabel,
  statusTestId,
  value,
  placeholder,
  configured,
  localVisible,
  revealedValue,
  revealedTestId,
  revealing,
  clearing,
  busy,
  eyeAriaLabel,
  eyeTitleShow,
  eyeTitleHide,
  clearLabel,
  clearTestId,
  onChange,
  onToggleEye,
  onClear,
}: DoubaoCredentialFieldProps) {
  const showing = Boolean(value ? localVisible : revealedValue);
  return (
    <div className={s.field}>
      <div className={s.fieldLabelRow}>
        <label htmlFor={id}>{label}</label>
        <span className={s.fieldSub} data-testid={statusTestId}>
          {statusLabel}
        </span>
      </div>
      <div className={s.inputRow}>
        <div className={s.passwordWrap}>
          <input
            id={id}
            className={`${s.input} ${s.inputMono}`}
            type={localVisible ? "text" : "password"}
            value={value}
            disabled={busy || clearing}
            placeholder={placeholder}
            autoComplete="off"
            onChange={(event) => onChange(event.target.value)}
          />
          <IconButton
            variant="ghost"
            size="sm"
            className={s.eyeBtn}
            disabled={busy || clearing || revealing}
            title={showing ? eyeTitleHide : eyeTitleShow}
            aria-label={eyeAriaLabel}
            onClick={onToggleEye}
          >
            {revealing ? (
              <LoadingIndicator size="sm" />
            ) : showing ? (
              <UiEyeOffIcon size={16} aria-hidden="true" />
            ) : (
              <UiEyeIcon size={16} aria-hidden="true" />
            )}
          </IconButton>
        </div>
        {configured ? (
          <Button
            variant="outline"
            tone="danger"
            size="lg"
            className={s.clearBtn}
            data-testid={clearTestId}
            disabled={busy || clearing}
            leadingIcon={clearing ? <LoadingIndicator size="sm" /> : <ChatDeleteIcon size={12} aria-hidden="true" />}
            onClick={onClear}
          >
            {clearing ? "清除中…" : clearLabel}
          </Button>
        ) : null}
      </div>
      {revealedValue && !value ? (
        <div className={s.revealedHint} data-testid={revealedTestId}>
          <span>{revealedValue}</span>
        </div>
      ) : null}
    </div>
  );
}
