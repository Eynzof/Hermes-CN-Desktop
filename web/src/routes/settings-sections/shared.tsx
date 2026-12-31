import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useState, type ReactNode } from "react";
import { NavExternalIcon } from "@hermes/icons";
import { Button, Field, Input, Select } from "@hermes/shared-ui";
import type { ConfigSchemaField, RuntimeInfo } from "@hermes/protocol";
import { CopyButton } from "@/components/ui/copy-button";
import { translateConfigField, translateConfigOption } from "@/lib/config-translations";
import { openExternalUrl } from "@/lib/external-links";
import s from "../settings.module.css";

export interface SettingsSectionProps {
  showHeading?: boolean;
}

export const CATEGORY_CN: Record<string, string> = {
  general: "常规",
  agent: "Agent",
  terminal: "终端",
  display: "显示",
  delegation: "委派",
  memory: "记忆",
  compression: "上下文压缩",
  security: "安全",
  browser: "浏览器",
  voice: "语音",
  tts: "TTS",
  stt: "STT",
  logging: "日志",
  discord: "Discord",
  auxiliary: "辅助模型",
};

export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.filterGroup}>
      <span className={s.filterLabel}>{label}</span>
      <div className={s.segmented}>{children}</div>
    </div>
  );
}

export function DebugCard({ icon, title, sub, children, wide }: {
  icon: ReactNode;
  title: string;
  sub?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <section className={s.debugCard} data-wide={wide ? "true" : undefined}>
      <div className={s.debugCardHeader}>
        <div className={s.debugCardIcon}>{icon}</div>
        <div>
          <h3>{title}</h3>
          {sub && <p>{sub}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

export function RuntimeField({ label, value, mono, wide, title }: {
  label: string;
  value: string | number | boolean | undefined;
  mono?: boolean;
  wide?: boolean;
  title?: string;
}) {
  const display = value === undefined || value === "" ? "—" : String(value);
  return (
    <div className={s.runtimeField} data-wide={wide ? "true" : undefined} title={title}>
      <span>{label}</span>
      <b data-mono={mono ? "true" : undefined}>{display}</b>
    </div>
  );
}

export function ExternalLinkField({ label, href, text, wide }: {
  label: string;
  href: string;
  text: string;
  wide?: boolean;
}) {
  return (
    <div className={s.runtimeField} data-wide={wide ? "true" : undefined}>
      <span>{label}</span>
      <b data-mono="true">
        <ExternalTextLink href={href}>{text}</ExternalTextLink>
      </b>
    </div>
  );
}

export function ContactField({ label, children, className }: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`${s.runtimeField} ${className ?? ""}`} data-wide="true">
      <span>{label}</span>
      <div className={s.contactLines}>{children}</div>
    </div>
  );
}

export function ContactCopyLine({ label, value }: { label: string; value: string }) {
  return (
    <div className={s.contactCopyLine}>
      <span className={s.contactCopyLabel}>{label}：</span>
      <b className={s.contactCopyValue}>{value}</b>
      <CopyButton className={s.contactCopyButton} text={value} showStatusIcon={false}>
        复制
      </CopyButton>
    </div>
  );
}

export function ExternalTextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className={`${s.link} ${s.externalLink}`}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void openExternalUrl(href);
      }}
    >
      {children}
      <NavExternalIcon size={12} aria-hidden="true" />
    </a>
  );
}

export function runtimeModeLabel(mode: RuntimeInfo["mode"] | undefined): string {
  switch (mode) {
    case "managed": return "内置";
    case "managed-pending": return "等待安装";
    case "external-command": return "外部命令";
    case "external-path": return "系统 PATH";
    case "dev-command": return "开发命令";
    case "dev-source": return "源码模式";
    case "path-fallback": return "回退到 PATH";
    case "missing": return "未找到";
    default: return mode ?? "未知";
  }
}

export function kernelRuntimeTagLabel(
  current:
    | { runtimeVersion: string; source: string; sourceCommit?: string }
    | null
    | undefined,
): string | null {
  if (!current) return null;
  if (current.source === "local-source" || current.runtimeVersion.startsWith("dev-local-")) {
    const commit = shortCommit(current.sourceCommit);
    return commit ? `dev-local · ${commit}` : "dev-local";
  }
  return `runtime-v${current.runtimeVersion}`;
}

export function runtimeSourceLabel(source: string | undefined): string {
  switch (source) {
    case "local-source": return "本地源码安装";
    case "update": return "在线更新";
    case "bundled": return "安装包内置";
    case "managed": return "内置内核";
    default: return source ?? "未知来源";
  }
}

export function shortCommit(commit: string | undefined): string {
  return shortHash(commit, 12);
}

export function shortHash(hash: string | undefined, length: number): string {
  return hash ? hash.slice(0, length) : "";
}

export function formatDateTime(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function Row({ label, sub, right }: { label: string; sub?: ReactNode; right: ReactNode }) {
  return (
    <div className={s.row}>
      <div className={s.rowLeft}>
        <div className={s.rowLabel}>{label}</div>
        {sub && <div className={s.rowSub}>{sub}</div>}
      </div>
      <div className={s.rowRight}>{right}</div>
    </div>
  );
}

export function RadioGroup({ value, options, onChange }: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <div className={s.radioGroup}>
      {options.map((o) => (
        <button key={o.value} type="button" className={s.radioBtn} data-active={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function ConfigFieldRow({ fieldKey, field, value, onSave, showCategory }: {
  fieldKey: string;
  field: ConfigSchemaField;
  value: any;
  onSave: (val: any) => void;
  showCategory?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [localVal, setLocalVal] = useState(String(value ?? ""));

  const handleSave = () => {
    let parsed: any = localVal;
    if (field.type === "number") parsed = Number(localVal);
    if (field.type === "boolean") parsed = localVal === "true";
    onSave(parsed);
    setEditing(false);
  };

  const label = translateConfigField(fieldKey, field.description || fieldKey);

  if (field.type === "select" && field.options) {
    return (
      <Row
        label={label}
        sub={showCategory ? `[${CATEGORY_CN[field.category] ?? field.category}] ${fieldKey}` : fieldKey}
        right={<Select value={String(value ?? "")} onChange={(e) => onSave(e.target.value)}>{field.options.map((o) => <option key={o} value={o}>{translateConfigOption(fieldKey, o)}</option>)}</Select>}
      />
    );
  }

  if (field.type === "boolean") {
    return (
      <Row
        label={label}
        sub={showCategory ? `[${CATEGORY_CN[field.category] ?? field.category}] ${fieldKey}` : fieldKey}
        right={<button type="button" className={s.toggle} data-on={!!value} onClick={() => onSave(!value)}><span className={s.toggleThumb} /></button>}
      />
    );
  }

  return (
    <Row
      label={label}
      sub={showCategory ? `[${CATEGORY_CN[field.category] ?? field.category}] ${fieldKey}` : fieldKey}
      right={editing ? (
        <div style={{ display: "flex", gap: 8 }}>
          <Input mono value={localVal} onChange={(e) => setLocalVal(e.target.value)} onKeyDown={(e) => !isImeComposingKeyboardEvent(e) && e.key === "Enter" && handleSave()} autoFocus style={{ width: 200 }} fullWidth={false} />
          <Button variant="solid" tone="accent" onClick={handleSave}>保存</Button>
          <Button variant="outline" onClick={() => setEditing(false)}>取消</Button>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontFamily: "var(--h-font-mono)", fontSize: 12, color: "var(--h-text-2)" }}>{value != null ? String(value) : "—"}</span>
          <Button variant="outline" onClick={() => { setLocalVal(String(value ?? "")); setEditing(true); }}>编辑</Button>
        </div>
      )}
    />
  );
}

export function FieldRow({ label, value, onChange, placeholder }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <Field label={label} className={s.fieldRow}>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </Field>
  );
}

export function getNestedValue(obj: any, path: string): any {
  if (!obj) return undefined;
  return path.split(".").reduce((o, k) => o?.[k], obj);
}

export function groupBy<T>(arr: T[], fn: (item: T) => string): Record<string, T[]> {
  const result: Record<string, T[]> = {};
  for (const item of arr) {
    const key = fn(item);
    (result[key] ??= []).push(item);
  }
  return result;
}
