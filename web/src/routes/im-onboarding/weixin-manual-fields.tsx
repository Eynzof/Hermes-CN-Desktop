import { ChatSaveIcon, SysFailIcon } from "@hermes/icons";
import s from "../im-onboarding.module.css";
import { Field } from "./shared";

export interface WeixinManualFieldsProps {
  accountId: string;
  onAccountIdChange: (value: string) => void;
  accountIdPlaceholder: string;
  token: string;
  onTokenChange: (value: string) => void;
  tokenPlaceholder: string;
  hasPartialManualCredentials: boolean;
  manualValidationError: string | null;
  baseUrl: string;
  onBaseUrlChange: (value: string) => void;
  cdnBaseUrl: string;
  onCdnBaseUrlChange: (value: string) => void;
  onSave: () => void;
  canSubmitManualSave: boolean;
  manualSaveLabel: string;
  isRemote: boolean;
  initialReadsReady: boolean;
}

export function WeixinManualFields({
  accountId,
  onAccountIdChange,
  accountIdPlaceholder,
  token,
  onTokenChange,
  tokenPlaceholder,
  hasPartialManualCredentials,
  manualValidationError,
  baseUrl,
  onBaseUrlChange,
  cdnBaseUrl,
  onCdnBaseUrlChange,
  onSave,
  canSubmitManualSave,
  manualSaveLabel,
  isRemote,
  initialReadsReady,
}: WeixinManualFieldsProps) {
  return (
    <div className={s.anchorBlock}>
      <Field label="微信接入账号" desc="扫码成功后自动带出；恢复旧配置时才需要手动填。" meta="WEIXIN_ACCOUNT_ID">
        <input
          value={accountId}
          onChange={(e) => onAccountIdChange(e.target.value)}
          placeholder={accountIdPlaceholder}
        />
      </Field>
      <Field label="微信接入口令" desc="敏感信息，只保存在当前档案。" meta="WEIXIN_TOKEN">
        <input
          type="password"
          value={token}
          onChange={(e) => onTokenChange(e.target.value)}
          placeholder={tokenPlaceholder}
        />
      </Field>
      {hasPartialManualCredentials ? (
        <div className={s.errorBox} role="alert" data-testid="weixin-partial-manual-error">
          <SysFailIcon size={16} aria-hidden="true" />
          <span>
            切换或手动填写微信账号时，必须同时填写新的微信接入账号和接入口令；仅修改访问策略请将这两栏留空。
          </span>
        </div>
      ) : null}
      {manualValidationError ? (
        <div className={s.errorBox} role="alert" data-testid="weixin-invalid-manual-error">
          <SysFailIcon size={16} aria-hidden="true" />
          <span>{manualValidationError}</span>
        </div>
      ) : null}
      <Field label="消息接口地址" desc="保持默认即可，不确定就别改。" meta="WEIXIN_BASE_URL">
        <input value={baseUrl} onChange={(e) => onBaseUrlChange(e.target.value)} />
      </Field>
      <Field label="媒体接口地址" desc="用于图片、文件等媒体内容，默认即可。" meta="WEIXIN_CDN_BASE_URL">
        <input value={cdnBaseUrl} onChange={(e) => onCdnBaseUrlChange(e.target.value)} />
      </Field>
      <div className={s.sectionActions}>
        <button
          type="button"
          className={`${s.btn} ${s.primary}`}
          onClick={onSave}
          disabled={!canSubmitManualSave}
        >
          <ChatSaveIcon size={16} aria-hidden="true" />
          <span>{manualSaveLabel}</span>
        </button>
        {!isRemote && !initialReadsReady ? (
          <small className={s.scopeNote}>正在读取当前微信绑定与平台状态…</small>
        ) : null}
      </div>
    </div>
  );
}
