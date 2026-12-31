import type { CommunityDoctorModel, DoctorCheckStatus } from "./community-doctor";

const REDACTED = "[已脱敏]";

/**
 * Masks macOS (`/Users/<name>`), Linux (`/home/<name>`), and Windows
 * (`C:\Users\<name>`) home directories into `~` so personal usernames never
 * leak into UI details or copied diagnostic reports.
 */
export function redactLocalPath(input: string): string {
  if (!input) return input;
  return input
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "~");
}

/**
 * Strips API keys, bearer tokens, JWTs, URL credentials, key/value secret
 * assignments, and personal OS home paths from any diagnostic string.
 */
export function redactDiagnosticText(input: string): string {
  if (!input) return "";
  let out = redactLocalPath(input);

  // URL basic-auth credentials: https://user:pass@host -> https://[已脱敏]@host
  out = out.replace(/(https?:\/\/)([^\s/@:]+:[^\s/@]+)(@)/gi, `$1${REDACTED}$3`);

  // Authorization / Bearer headers & JWTs
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}\b/gi, `$1${REDACTED}`);
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REDACTED);

  // Common provider / VCS / platform secret prefixes
  out = out.replace(
    /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
    REDACTED,
  );

  // Key-value assignments for sensitive fields (env or yaml or query string)
  out = out.replace(
    /\b([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key|credential)[A-Za-z0-9_.-]*)(\s*[:=]\s*)(["']?)([^\s,"'`;\n]+)\3/gi,
    (_m, key: string, sep: string, quote: string, val: string) => {
      if (
        val === REDACTED ||
        val === "***" ||
        val === "true" ||
        val === "false" ||
        val === "null" ||
        val.startsWith("${") ||
        val.startsWith("$")
      ) {
        return `${key}${sep}${quote}${val}${quote}`;
      }
      return `${key}${sep}${quote}${REDACTED}${quote}`;
    },
  );

  return out;
}

const SENSITIVE_YAML_KEY_RE =
  /^(\s*(?:-\s*)?["']?[A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key|auth_token|client_secret|refresh_token)[A-Za-z0-9_.-]*["']?\s*:\s*)(.+)$/i;

/**
 * Redacts sensitive scalar values in raw `config.yaml` text before rendering
 * inside the read-only file locator modal.
 */
export function redactYamlForPreview(yaml: string): string {
  if (!yaml) return "";
  return yaml
    .split(/\r?\n/)
    .map((line) => {
      const match = SENSITIVE_YAML_KEY_RE.exec(line);
      if (!match) return redactDiagnosticText(line);
      const prefix = match[1]!;
      const rawValue = match[2]!.trim();
      if (
        !rawValue ||
        rawValue === "null" ||
        rawValue === "~" ||
        rawValue === '""' ||
        rawValue === "''" ||
        rawValue.startsWith("#") ||
        rawValue.startsWith("${") ||
        rawValue.startsWith("$")
      ) {
        return redactLocalPath(line);
      }
      return `${prefix}${REDACTED}`;
    })
    .join("\n");
}

function statusLabelZh(status: DoctorCheckStatus): string {
  if (status === "ok") return "正常";
  if (status === "warn") return "需关注";
  if (status === "err") return "异常";
  if (status === "scanning") return "检测中";
  return "待检测";
}

export interface RedactedDiagnosticsSummaryInput {
  model: CommunityDoctorModel;
  profile: string;
  desktopVersion: string;
  coreVersion: string;
  hostLabel: string;
  generatedAtIso?: string;
}

/**
 * Builds a strictly redacted plain-text diagnostic report safe for sharing in
 * community support groups or issue trackers.
 */
export function buildRedactedDiagnosticsSummary(input: RedactedDiagnosticsSummaryInput): string {
  const { model, profile, desktopVersion, coreVersion, hostLabel } = input;
  const iso = input.generatedAtIso ?? new Date().toISOString();
  const stamp = `${iso.replace("T", " ").slice(0, 19)} UTC`;
  const desktopTag = desktopVersion.startsWith("v") ? desktopVersion : `v${desktopVersion}`;
  const coreTag = coreVersion === "—" ? "未知" : coreVersion.startsWith("v") ? coreVersion : `v${coreVersion}`;
  const doneCount = model.counts.ok + model.counts.warn + model.counts.err;

  const lines: string[] = [
    "Hermes Agent 中文社区桌面版 · 脱敏诊断摘要",
    `生成时间：${stamp}`,
    `版本信息：桌面端 ${desktopTag} · 内核 ${coreTag} · ${hostLabel}`,
    `当前档案：${profile}（已自动隐藏密钥、令牌与本机用户名路径）`,
    `体检结论：正常 ${model.counts.ok} 项 / 需关注 ${model.counts.warn} 项 / 异常 ${model.counts.err} 项${
      model.isScanning ? `（扫描中，已完成 ${doneCount}/${model.counts.total}）` : ""
    }`,
    "",
    "【检测明细】",
  ];

  for (const group of model.groups) {
    lines.push(`\n[${group.title}]`);
    const groupChecks = model.checks.filter((check) => check.group === group.id);
    for (const check of groupChecks) {
      lines.push(`- [${statusLabelZh(check.status)}] ${check.name}：${redactDiagnosticText(check.summary)}`);
      if (check.configIssues && check.configIssues.length > 0) {
        lines.push("  · 来源接口：GET /api/config/issues");
        for (const issue of check.configIssues) {
          const locParts: string[] = [];
          if (issue.fieldPath) locParts.push(`字段 ${issue.fieldPath}`);
          if (typeof issue.line === "number") locParts.push(`第 ${issue.line} 行`);
          const loc = locParts.length > 0 ? `（${locParts.join(" · ")}）` : "";
          const sev = issue.severity === "error" ? "错误" : issue.severity === "warning" ? "警告" : "提示";
          lines.push(`  · [${sev}] ${redactDiagnosticText(issue.message)}${loc}`);
          if (issue.hint) {
            lines.push(`    建议：${redactDiagnosticText(issue.hint)}`);
          }
        }
      } else if (check.status === "err" || check.status === "warn") {
        for (const kv of check.kv) {
          lines.push(`  · ${kv.key}：${redactDiagnosticText(kv.value)}`);
        }
      }
    }
  }

  return redactDiagnosticText(lines.join("\n"));
}
