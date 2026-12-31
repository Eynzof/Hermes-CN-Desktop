import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import {
  AiMigrationIcon,
  ChatCopyIcon,
  DocFolderOpenIcon,
  ImRefreshIcon,
  SysShieldOkIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type {
  ConfigMigrationCandidate,
  ConfigMigrationImportResult,
  ConfigMigrationScanResult,
} from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { runtime } from "@/lib/runtime";
import { buildConfigMigrationAssistantPrompt } from "@/lib/config-migration-assistant";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import { reloadUiStore } from "@/lib/ui-store";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { activeProfileAtom, profileSwitchingAtom } from "@/stores/ui";
import { composerPrefillAtom } from "@/stores/panel";
import { BackupMigrationHubTabs } from "@/components/app-shell/config-hub-tabs";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import settings from "./settings.module.css";
import s from "./config-migration.module.css";

function formatBytes(value: number | undefined): string {
  if (value == null) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function sourceKindLabel(kind: string): string {
  switch (kind) {
    case "wsl":
      return "WSL";
    case "manual":
      return "手动";
    case "env":
      return "HERMES_HOME";
    default:
      return "本机";
  }
}

function candidateSummary(candidate: ConfigMigrationCandidate): string[] {
  const parts: string[] = [];
  if (candidate.hasConfig) parts.push("config.yaml");
  if (candidate.hasEnv) parts.push(".env");
  if (candidate.hasAuth) parts.push("auth.json");
  if (candidate.hasSkills) parts.push("skills");
  if (candidate.hasMemories) parts.push("memories");
  return parts;
}

function CandidateCard({
  candidate,
  active,
  onSelect,
}: {
  candidate: ConfigMigrationCandidate;
  active: boolean;
  onSelect: () => void;
}) {
  const summary = candidateSummary(candidate);
  const hasSecrets = candidate.copyEntries.some((entry) => entry.containsSecrets);
  return (
    <button
      type="button"
      className={s.candidateCard}
      data-active={active ? "true" : undefined}
      onClick={onSelect}
    >
      <div className={s.candidateHead}>
        <span className={s.candidateTitle}>{candidate.label}</span>
        {active && <SysSuccessIcon size={16} />}
      </div>
      <div className={s.pathText}>{candidate.path}</div>
      <div className={s.badgeRow}>
        <span className={s.badge}>{sourceKindLabel(candidate.sourceKind)}</span>
        {summary.map((item) => <span key={item} className={s.badge}>{item}</span>)}
        {hasSecrets && <span className={s.secretBadge}>包含密钥</span>}
      </div>
      <div className={s.codeText}>建议导入到档案：{candidate.recommendedTargetProfile}</div>
    </button>
  );
}

function MigrationPreview({
  candidate,
  importing,
  onImport,
}: {
  candidate: ConfigMigrationCandidate;
  importing: boolean;
  onImport: () => void;
}) {
  const hasSecrets = candidate.copyEntries.some((entry) => entry.containsSecrets);
  return (
    <section className={s.previewPanel}>
      <h3 className={s.previewTitle}>迁移预览</h3>
      <p className={s.introText}>
        会把 <code>{candidate.path}</code> 里的配置复制到桌面端自己的目录，不会覆盖桌面端现有的配置。如果当前档案已经配置过，会导入到一个新档案。
      </p>
      {hasSecrets && (
        <Alert tone="warning" size="sm" icon={<SysWarnIcon size={16} aria-hidden="true" />}>
          这里包含 <code>.env</code> 或 <code>auth.json</code>，导入后这些密钥只保存在桌面端自己的目录。
        </Alert>
      )}
      <div className={s.entryList}>
        {candidate.copyEntries.map((entry) => (
          <div key={entry.path} className={s.entryItem}>
            <span>{entry.path}{entry.containsSecrets ? " · 密钥" : ""}</span>
            <span className={s.entryMeta}>
              {entry.kind === "directory" ? "目录" : entry.kind === "file" ? "文件" : entry.kind} · {formatBytes(entry.sizeBytes)}
            </span>
          </div>
        ))}
      </div>
      {candidate.warnings.length > 0 && (
        <ul className={s.warningList}>
          {candidate.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      )}
      <div className={s.actions}>
        <Button type="button" variant="solid" tone="accent" onClick={onImport} loading={importing} leadingIcon={<SysShieldOkIcon size={12} />}>
          开始迁移并切换
        </Button>
      </div>
    </section>
  );
}

function LegacyConfigMigrationRoute() {
  const queryClient = useQueryClient();
  const setActiveProfile = useSetAtom(activeProfileAtom);
  const setSwitching = useSetAtom(profileSwitchingAtom);
  const [scanResult, setScanResult] = useState<ConfigMigrationScanResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [lastImport, setLastImport] = useState<ConfigMigrationImportResult | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    // StrictMode（dev）会模拟 mount→unmount→remount，卸载时已把 mountedRef 置 false，
    // 必须在重新挂载时复位为 true，否则后续 scan 完成时会被 `!mountedRef.current` 拦掉，
    // 页面永远停在“扫描中”。
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const candidates = scanResult?.candidates ?? [];
  const selected = useMemo(
    () => candidates.find((candidate) => candidate.id === selectedId) ?? candidates[0] ?? null,
    [candidates, selectedId],
  );

  useEffect(() => {
    if (!selectedId && candidates[0]) setSelectedId(candidates[0].id);
  }, [candidates, selectedId]);

  const scan = async (manualPath?: string) => {
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const api = window.hermesDesktop?.scanConfigMigration;
      if (!api) throw new Error("配置迁移只能在桌面端使用。");
      const result = await api(manualPath ? { manualPath } : undefined);
      if (!mountedRef.current) return;
      setScanResult(result);
      setSelectedId(result.candidates[0]?.id ?? null);
      if (result.candidates.length === 0) {
        setMessage("没有找到可以迁移的 Hermes 配置。可以点“手动选择目录”，选中已有的 .hermes 文件夹。");
      }
    } catch (err) {
      if (mountedRef.current) setError(formatOperationError(err, "扫描配置"));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => void scan(), 250);
    return () => window.clearTimeout(timer);
  }, []);

  const chooseManualDirectory = async () => {
    setError("");
    const picker = window.hermesDesktop?.pickDirectory;
    if (!picker) {
      setError("选择目录只能在桌面端使用。");
      return;
    }
    const result = await picker();
    const path = result.paths[0];
    if (!result.canceled && path) await scan(path);
  };

  const importSelected = async () => {
    if (!selected) return;
    setImporting(true);
    setError("");
    setMessage("");
    setLastImport(null);
    setSwitching({ active: true, targetName: selected.recommendedTargetProfile });
    try {
      const api = window.hermesDesktop?.importConfigMigration;
      if (!api) throw new Error("配置迁移只能在桌面端使用。");
      const result = await api({
        sourcePath: selected.path,
        recommendedTargetProfile: selected.recommendedTargetProfile,
      });
      setLastImport(result);
      if (!result.ok) throw new Error(result.error || "迁移失败");
      recordFeatureUsed("backup_migration");
      runtime.applyConfigMigrationResult(result);
      forceExistingGatewayReconnect("config-migration");
      if (result.targetProfileName) setActiveProfile(result.targetProfileName);
      await reloadUiStore();
      await queryClient.invalidateQueries();
      setMessage(`已迁移到档案 ${result.targetProfileName ?? "default"}，内核已重启。`);
    } catch (err) {
      setError(formatOperationError(err, "迁移配置"));
    } finally {
      setSwitching({ active: false });
      setImporting(false);
    }
  };

  const sub = scanResult
    ? `找到 ${scanResult.candidates.length} 处配置 · 当前档案 ${scanResult.currentProfile}`
    : loading
      ? "扫描中…"
      : "从本机或 WSL 里已安装的 Hermes 复制配置";

  return (
    <SectionShell title="配置迁移" sub={sub} tabs={<BackupMigrationHubTabs active="migration" />}>
      <SettingsHero
        ok={!loading && !importing}
        icon={<SysShieldOkIcon size={24} />}
        eyebrow="Hermes Agent 配置迁移"
        title="把已有的 Hermes 配置复制到桌面端"
        description="桌面端使用自己的内核，不会直接读取系统里的 ~/.hermes。你确认后，这里会复制配置、密钥、技能和记忆，省得重新填 API Key。"
        badge={<span className={settings.statusBadge} data-on={!loading && !importing}>{loading ? "扫描中" : importing ? "迁移中" : `找到 ${candidates.length} 处`}</span>}
      />

      <div className={s.actions}>
        <Button type="button" variant="outline" onClick={() => scan()} disabled={importing} loading={loading} leadingIcon={<ImRefreshIcon size={12} />}>
          重新扫描
        </Button>
        <Button type="button" variant="outline" onClick={chooseManualDirectory} disabled={loading || importing}>
          <DocFolderOpenIcon size={12} />
          手动选择目录
        </Button>
      </div>

      {message && <Alert tone={lastImport?.ok ? "success" : "neutral"} size="sm">{message}</Alert>}
      {error && <Alert tone="danger" size="sm">{error}</Alert>}
      {scanResult?.warnings.map((warning) => <Alert key={warning} tone="warning" size="sm">{warning}</Alert>)}

      <div className={s.candidateGrid}>
        {candidates.map((candidate) => (
          <CandidateCard
            key={candidate.id}
            candidate={candidate}
            active={selected?.id === candidate.id}
            onSelect={() => setSelectedId(candidate.id)}
          />
        ))}
      </div>

      {selected && <MigrationPreview candidate={selected} importing={importing} onImport={importSelected} />}

      {lastImport?.ok && (
        <div className={s.previewPanel}>
          <h3 className={s.previewTitle}>迁移结果</h3>
          <p className={s.introText}>已导入 {lastImport.importedEntries.length} 项：{lastImport.importedEntries.join("、")}</p>
          {lastImport.warnings.length > 0 && (
            <ul className={s.warningList}>
              {lastImport.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
        </div>
      )}
    </SectionShell>
  );
}

async function buildPromptFromCurrentRuntime(): Promise<string> {
  const runtimeConfig = window.hermesDesktop?.getRuntimeConfig?.() ?? window.__HERMES_RUNTIME__ ?? null;
  const runtimeInfo = await window.hermesDesktop?.getRuntimeInfo?.().catch(() => null) ?? null;
  return buildConfigMigrationAssistantPrompt({
    runtimeConfig,
    runtimeInfo,
    collectedAt: new Date().toISOString(),
  });
}

function ConfigMigrationAssistantRoute() {
  const navigate = useNavigate();
  const setPrefill = useSetAtom(composerPrefillAtom);
  const [preparing, setPreparing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const startMigrationGuide = useCallback(async () => {
    if (preparing) return;
    setPreparing(true);
    setMessage("");
    setError("");
    try {
      const prompt = await buildPromptFromCurrentRuntime();
      setPrefill({ text: prompt, nonce: Date.now() });
      navigate("/");
    } catch (err) {
      setError(formatOperationError(err, "准备迁移说明"));
    } finally {
      setPreparing(false);
    }
  }, [navigate, preparing, setPrefill]);

  const copyPrompt = useCallback(async () => {
    setCopying(true);
    setMessage("");
    setError("");
    try {
      const prompt = await buildPromptFromCurrentRuntime();
      await navigator.clipboard.writeText(prompt);
      setMessage("已复制迁移说明，可以粘贴到任意 Hermes 对话里使用。");
    } catch (err) {
      setError(formatOperationError(err, "复制迁移说明"));
    } finally {
      setCopying(false);
    }
  }, []);

  return (
    <SectionShell
      title="配置迁移"
      sub="把已有的 Hermes 配置迁移到桌面端"
      tabs={<BackupMigrationHubTabs active="migration" />}
    >
      <SettingsHero
        ok={!preparing}
        icon={<AiMigrationIcon size={24} />}
        eyebrow="Hermes Agent 配置迁移"
        title="让 Hermes 帮你迁移已有配置"
        description="如果你之前在命令行版、其他档案或其他目录里配置过模型、密钥、MCP、技能或记忆，可以从这里迁移过来。点击后会把一段迁移说明填进新对话的输入框，你确认后再发给 Hermes。"
        badge={<span className={settings.statusBadge} data-on={!preparing}>{preparing ? "准备中" : "向导"}</span>}
      />

      <div className={s.actions}>
        <Button type="button" variant="solid" tone="accent" onClick={startMigrationGuide} disabled={preparing}>
          <AiMigrationIcon size={12} />
          {preparing ? "正在准备…" : "开始迁移向导"}
        </Button>
        <Button type="button" variant="outline" onClick={copyPrompt} disabled={preparing || copying}>
          <ChatCopyIcon size={12} />
          {copying ? "正在复制…" : "复制迁移说明"}
        </Button>
      </div>

      {message && <Alert tone="success" size="sm">{message}</Alert>}
      {error && <Alert tone="danger" size="sm">{error}</Alert>}

      <div className={s.assistantGrid}>
        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>适合迁移的内容</h3>
          <div className={s.entryList}>
            <div className={s.entryItem}>
              <span>模型和密钥</span>
              <span className={s.entryMeta}>服务商 / API Key / Base URL</span>
            </div>
            <div className={s.entryItem}>
              <span>工具和扩展</span>
              <span className={s.entryMeta}>MCP / 技能 / 插件 / 脚本</span>
            </div>
            <div className={s.entryItem}>
              <span>个性化数据</span>
              <span className={s.entryMeta}>记忆 / 人格（SOUL.md）/ 常用配置</span>
            </div>
          </div>
        </section>

        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>迁移会怎样进行</h3>
          <div className={s.stepList}>
            <div><b>1. 先检查来源</b><span>Hermes 会帮你确认旧配置可能保存在哪里。</span></div>
            <div><b>2. 再给迁移建议</b><span>哪些可以直接迁移，哪些需要你确认或手动调整。</span></div>
            <div><b>3. 确认后再修改</b><span>没有你的确认，不会改文件、覆盖配置或重启服务。</span></div>
            <div><b>4. 最后验证结果</b><span>检查模型、工具、技能和记忆是否能正常使用。</span></div>
          </div>
        </section>
      </div>

      <section className={s.promptPanel}>
        <h3 className={s.previewTitle}>迁移前请注意</h3>
        <p className={s.introText}>
          迁移时可能会用到 API Key、登录信息和本地文件路径。Hermes 会先只读检查，需要写入或覆盖文件时会先问你。
        </p>
      </section>
    </SectionShell>
  );
}

export function ConfigMigrationRoute() {
  const [searchParams] = useSearchParams();
  const webapp = runtime.isGatewayWebapp();
  if (webapp || runtime.isAttached()) {
    return (
      <SectionShell
        title="配置迁移"
        sub="配置迁移只适用于内置内核"
        tabs={<BackupMigrationHubTabs active="migration" />}
      >
        <Alert tone="info" size="sm">
          {webapp
            ? "配置迁移仅在桌面端可用。请在桌面应用中打开“备份与迁移”。"
            : "当前正在使用外部 Hermes，桌面端不会把本机配置复制过去。请在那台 Hermes 上自行迁移，或先切回内置内核。"}
        </Alert>
      </SectionShell>
    );
  }
  if (searchParams.get("legacy") === "1") return <LegacyConfigMigrationRoute />;
  return <ConfigMigrationAssistantRoute />;
}
