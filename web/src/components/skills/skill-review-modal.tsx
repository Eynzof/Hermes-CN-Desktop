import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CtrlCloseIcon, SysShieldAlertIcon } from "@hermes/icons";
import { Alert, Badge, Button, Dialog } from "@hermes/shared-ui";
import {
  canInstallWithScanState,
  fetchSkillHubFilePreview,
  fetchSkillHubPreview,
  fetchSkillHubScan,
  formatSkillSourceLabel,
  isHardBlockedScan,
  isUnsupportedSkillReviewEndpointError,
  normalizeSkillFileTree,
  requiresRiskAcknowledgement,
  type SkillHubPreview,
  type SkillScanFinding,
  type SkillScanLoadState,
  type SkillScanReport,
} from "@/lib/skill-review";
import { SkillReviewScanBanner } from "./skill-review-scan-banner";
import {
  SkillReviewSourceViewer,
  type SkillFileViewState,
} from "./skill-review-source-viewer";
import s from "./skill-review-modal.module.css";

export interface SkillReviewTarget {
  identifier: string;
  name: string;
  title: string;
  description?: string;
  source: string;
  version?: string;
  installedVersion?: string;
  latestVersion?: string;
  license?: string;
  installed: boolean;
  hasUpdate?: boolean;
  bundled?: boolean;
  hasNameConflict?: boolean;
  staleExpired?: boolean;
}

export interface SkillReviewModalProps {
  open: boolean;
  target: SkillReviewTarget | null;
  profile: string;
  installing?: boolean;
  checkingUpdates?: boolean;
  updating?: boolean;
  uninstalling?: boolean;
  onClose: () => void;
  onInstall?: (target: SkillReviewTarget) => Promise<void> | void;
  onCheckUpdates?: () => Promise<void> | void;
  onApplyUpdate?: (target: SkillReviewTarget) => Promise<void> | void;
  onUninstall?: (target: SkillReviewTarget) => Promise<void> | void;
}

export function SkillReviewModal({
  open,
  target,
  profile,
  installing = false,
  checkingUpdates = false,
  updating = false,
  uninstalling = false,
  onClose,
  onInstall,
  onCheckUpdates,
  onApplyUpdate,
  onUninstall,
}: SkillReviewModalProps) {
  const [preview, setPreview] = useState<SkillHubPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [scan, setScan] = useState<SkillScanReport | null>(null);
  const [scanState, setScanState] = useState<SkillScanLoadState>("loading");
  const [scanError, setScanError] = useState<string | null>(null);
  const [findingsExpanded, setFindingsExpanded] = useState(true);

  const [activeFile, setActiveFile] = useState("SKILL.md");
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [fileCache, setFileCache] = useState<Record<string, SkillFileViewState>>({});

  const [riskChecked, setRiskChecked] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const fileReqSeqRef = useRef(0);
  const targetId = target?.identifier ?? null;
  const busy = installing || updating || uninstalling;

  const loadSingleFile = useCallback(
    async (identifier: string, filePath: string, currentPreview: SkillHubPreview | null) => {
      if (filePath === "SKILL.md" && currentPreview) {
        const content = currentPreview.skill_md ?? "";
        setFileCache((prev) => ({
          ...prev,
          "SKILL.md": {
            status: "ready",
            result: {
              kind: "text",
              file: "SKILL.md",
              content,
              sizeBytes: content.length,
              truncated: false,
            },
          },
        }));
        return;
      }

      const seq = ++fileReqSeqRef.current;
      setFileCache((prev) => ({ ...prev, [filePath]: { status: "loading" } }));
      try {
        const result = await fetchSkillHubFilePreview(identifier, filePath, profile);
        if (fileReqSeqRef.current !== seq) return;
        setFileCache((prev) => ({
          ...prev,
          [filePath]: { status: "ready", result },
        }));
      } catch (error) {
        if (fileReqSeqRef.current !== seq) return;
        if (isUnsupportedSkillReviewEndpointError(error)) {
          setFileCache((prev) => ({
            ...prev,
            [filePath]: {
              status: "ready",
              result: { kind: "legacy-unsupported", file: filePath },
            },
          }));
          return;
        }
        setFileCache((prev) => ({
          ...prev,
          [filePath]: {
            status: "error",
            message: error instanceof Error ? error.message : "无法读取该文件内容",
          },
        }));
      }
    },
    [profile],
  );

  const runScanOnly = useCallback(
    async (identifier: string) => {
      const seq = ++loadSeqRef.current;
      setScanState("loading");
      setScanError(null);
      try {
        const report = await fetchSkillHubScan(identifier, profile);
        if (loadSeqRef.current !== seq) return;
        setScan(report);
        setScanState("ready");
        setFindingsExpanded(report.findings.length > 0);
      } catch (error) {
        if (loadSeqRef.current !== seq) return;
        if (isUnsupportedSkillReviewEndpointError(error)) {
          setScan(null);
          setScanState("unsupported");
        } else {
          setScan(null);
          setScanState("error");
          setScanError(error instanceof Error ? error.message : "静态安全扫描失败");
        }
      }
    },
    [profile],
  );

  useEffect(() => {
    if (!open || !targetId) return;
    const seq = ++loadSeqRef.current;
    fileReqSeqRef.current += 1;
    const controller = new AbortController();

    setPreview(null);
    setPreviewLoading(true);
    setPreviewError(null);
    setScan(null);
    setScanState("loading");
    setScanError(null);
    setFindingsExpanded(true);
    setActiveFile("SKILL.md");
    setActiveFindingId(null);
    setFileCache({});
    setRiskChecked(false);
    setConfirmUninstall(false);
    setActionError(null);

    void Promise.allSettled([
      fetchSkillHubPreview(targetId, profile, controller.signal),
      fetchSkillHubScan(targetId, profile, controller.signal),
    ]).then(([previewRes, scanRes]) => {
      if (loadSeqRef.current !== seq || controller.signal.aborted) return;

      if (previewRes.status === "fulfilled") {
        const loadedPreview = previewRes.value;
        setPreview(loadedPreview);
        const skillMd = loadedPreview.skill_md ?? "";
        setFileCache({
          "SKILL.md": {
            status: "ready",
            result: {
              kind: "text",
              file: "SKILL.md",
              content: skillMd,
              sizeBytes: skillMd.length,
              truncated: false,
            },
          },
        });
      } else {
        setPreviewError(
          previewRes.reason instanceof Error
            ? previewRes.reason.message
            : "无法读取技能源码预览",
        );
      }
      setPreviewLoading(false);

      if (scanRes.status === "fulfilled") {
        const report = scanRes.value;
        setScan(report);
        setScanState("ready");
        setFindingsExpanded(report.findings.length > 0);
        if (report.findings.length > 0) {
          const first = report.findings[0]!;
          setActiveFindingId(first.id);
          if (first.file && first.file !== "SKILL.md") {
            void fetchSkillHubFilePreview(targetId, first.file, profile, controller.signal)
              .then((fileResult) => {
                if (loadSeqRef.current !== seq || controller.signal.aborted) return;
                setFileCache((prev) => ({
                  ...prev,
                  [first.file]: { status: "ready", result: fileResult },
                }));
                if (fileResult.kind !== "legacy-unsupported") {
                  setActiveFile(first.file);
                }
              })
              .catch(() => {
                // Keep SKILL.md visible on transient error; finding rows remain clickable.
              });
          }
        }
      } else if (isUnsupportedSkillReviewEndpointError(scanRes.reason)) {
        setScan(null);
        setScanState("unsupported");
      } else {
        setScan(null);
        setScanState("error");
        setScanError(
          scanRes.reason instanceof Error ? scanRes.reason.message : "静态安全扫描失败",
        );
      }
    });

    return () => {
      controller.abort();
      loadSeqRef.current += 1;
    };
  }, [open, profile, targetId]);

  const fileTree = useMemo(
    () => normalizeSkillFileTree(preview?.files ?? ["SKILL.md"]),
    [preview?.files],
  );
  const totalFiles =
    fileTree.rootFiles.length +
    fileTree.folders.reduce((acc, folder) => acc + folder.files.length, 0);

  const findings = useMemo(() => scan?.findings ?? [], [scan]);
  const findingsByFile = useMemo(() => {
    const map = new Map<string, SkillScanFinding[]>();
    for (const f of findings) {
      const list = map.get(f.file) ?? [];
      list.push(f);
      map.set(f.file, list);
    }
    return map;
  }, [findings]);

  const activeFileState: SkillFileViewState = useMemo(() => {
    if (fileCache[activeFile]) return fileCache[activeFile]!;
    if (previewLoading) return { status: "loading" };
    if (activeFile === "SKILL.md" && preview) {
      const content = preview.skill_md ?? "";
      return {
        status: "ready",
        result: {
          kind: "text",
          file: "SKILL.md",
          content,
          sizeBytes: content.length,
          truncated: false,
        },
      };
    }
    return { status: "loading" };
  }, [activeFile, fileCache, preview, previewLoading]);

  const handleSelectFile = (filePath: string, findingId?: string | null) => {
    if (!target) return;
    setActiveFile(filePath);
    if (findingId !== undefined) {
      setActiveFindingId(findingId);
    } else {
      const firstHit = (findingsByFile.get(filePath) ?? [])[0];
      setActiveFindingId(firstHit?.id ?? null);
    }
    const cached = fileCache[filePath];
    if (!cached || cached.status === "error") {
      void loadSingleFile(target.identifier, filePath, preview);
    }
  };

  const hardBlocked = isHardBlockedScan(scan);
  const needsRiskCheck =
    requiresRiskAcknowledgement(scan) || scanState === "unsupported";
  const canInstall =
    Boolean(target) &&
    !target?.installed &&
    !target?.bundled &&
    !target?.hasNameConflict &&
    !target?.staleExpired &&
    canInstallWithScanState(scan, scanState, riskChecked);

  const runAction = async (fn: () => Promise<void> | void, fallbackMsg: string) => {
    if (busy) return;
    setActionError(null);
    try {
      await fn();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : fallbackMsg);
    }
  };

  const resolvedVersion = target?.version || preview?.version;
  const resolvedLicense = target?.license || preview?.license;
  const resolvedSourceLabel = formatSkillSourceLabel(target?.source || preview?.source || "");

  return (
    <Dialog.Root
      open={open && Boolean(target)}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content
          className={s.modal}
          aria-describedby={undefined}
          data-testid="skill-review-modal"
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          {target ? (
            <>
              <header className={s.head}>
                <div className={s.headLeft}>
                  <div className={s.titleRow}>
                    <Dialog.Title asChild>
                      <h2 className={s.title}>{target.title}</h2>
                    </Dialog.Title>
                    <span className={s.ident} title={target.identifier}>
                      {target.name}
                    </span>
                    {target.bundled ? (
                      <Badge tone="neutral" variant="soft" size="sm">
                        已内置
                      </Badge>
                    ) : target.installed ? (
                      <Badge tone="success" variant="soft" size="sm">
                        已安装
                      </Badge>
                    ) : null}
                    {target.installed && target.hasUpdate ? (
                      <Badge tone="info" variant="soft" size="sm">
                        {target.installedVersion && target.latestVersion
                          ? `v${target.installedVersion} → v${target.latestVersion}`
                          : "可更新"}
                      </Badge>
                    ) : null}
                  </div>
                  <div className={s.metaRow}>
                    <span>
                      来源：<strong>{resolvedSourceLabel}</strong>
                    </span>
                    {resolvedVersion ? (
                      <>
                        <span className={s.metaSep}>·</span>
                        <span>
                          版本：<span className={s.metaMono}>v{resolvedVersion}</span>
                        </span>
                      </>
                    ) : null}
                    {resolvedLicense ? (
                      <>
                        <span className={s.metaSep}>·</span>
                        <span>
                          许可证：<span className={s.metaMono}>{resolvedLicense}</span>
                        </span>
                      </>
                    ) : null}
                    <span className={s.metaSep}>·</span>
                    <span>{totalFiles} 个文件</span>
                  </div>
                </div>
                <Button
                  iconOnly
                  variant="ghost"
                  size="sm"
                  aria-label="关闭窗口"
                  title="关闭窗口"
                  disabled={busy}
                  onClick={onClose}
                >
                  <CtrlCloseIcon size={16} />
                </Button>
              </header>

              <SkillReviewScanBanner
                scan={scan}
                scanState={scanState}
                scanError={scanError}
                hardBlocked={hardBlocked}
                totalFiles={totalFiles}
                findingsExpanded={findingsExpanded}
                activeFindingId={activeFindingId}
                busy={busy}
                onRerunScan={() => void runScanOnly(target.identifier)}
                onToggleExpanded={() => setFindingsExpanded((prev) => !prev)}
                onSelectFinding={(finding) => handleSelectFile(finding.file, finding.id)}
              />

              <SkillReviewSourceViewer
                fileTree={fileTree}
                totalFiles={totalFiles}
                activeFile={activeFile}
                activeFileState={activeFileState}
                previewError={previewError}
                findings={findings}
                findingsByFile={findingsByFile}
                activeFindingId={activeFindingId}
                hardBlocked={hardBlocked}
                onSelectFile={(filePath) => handleSelectFile(filePath)}
                onRetryFile={(filePath) =>
                  void loadSingleFile(target.identifier, filePath, preview)
                }
              />

              {actionError ? (
                <div className={s.actionErrorBar}>
                  <Alert tone="danger" size="sm" layout="inline" role="alert">
                    {actionError}
                  </Alert>
                </div>
              ) : null}

              <footer className={s.foot}>
                {target.bundled ? (
                  <>
                    <div className={s.footLeft}>
                      <span>该技能已随应用内置，可在「内置技能」中随时启停。</span>
                    </div>
                    <div className={s.footActions}>
                      <Button type="button" variant="outline" size="sm" onClick={onClose}>
                        关闭
                      </Button>
                    </div>
                  </>
                ) : target.installed ? (
                  confirmUninstall ? (
                    <>
                      <div className={s.footLeft}>
                        <span className={s.footDangerText}>
                          确认从档案「{profile}」卸载「{target.title}」？本地技能文件将被移除。
                        </span>
                      </div>
                      <div className={s.footActions}>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={uninstalling}
                          onClick={() => setConfirmUninstall(false)}
                        >
                          取消
                        </Button>
                        <Button
                          type="button"
                          variant="solid"
                          tone="danger"
                          size="sm"
                          loading={uninstalling}
                          disabled={uninstalling}
                          onClick={() =>
                            onUninstall &&
                            void runAction(() => onUninstall(target), "技能卸载失败")
                          }
                        >
                          确认卸载
                        </Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className={s.footLeft}>
                        {onUninstall ? (
                          <Button
                            type="button"
                            variant="outline"
                            tone="danger"
                            size="sm"
                            disabled={busy}
                            onClick={() => setConfirmUninstall(true)}
                          >
                            卸载技能
                          </Button>
                        ) : null}
                        <span>
                          当前已安装
                          {target.installedVersion ? ` v${target.installedVersion}` : ""} · 目标档案：
                          <strong>{profile}</strong>
                        </span>
                      </div>
                      <div className={s.footActions}>
                        {onCheckUpdates ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            loading={checkingUpdates}
                            disabled={busy || checkingUpdates}
                            onClick={() => void onCheckUpdates()}
                          >
                            检查更新
                          </Button>
                        ) : null}
                        {target.hasUpdate && onApplyUpdate ? (
                          <Button
                            type="button"
                            variant="solid"
                            tone="accent"
                            size="sm"
                            loading={updating}
                            disabled={busy}
                            onClick={() =>
                              void runAction(() => onApplyUpdate(target), "技能更新失败")
                            }
                          >
                            {target.latestVersion
                              ? `一键更新至 v${target.latestVersion}`
                              : "一键更新"}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={onClose}
                          >
                            关闭
                          </Button>
                        )}
                      </div>
                    </>
                  )
                ) : target.hasNameConflict ? (
                  <>
                    <div className={s.footLeft}>
                      <span className={s.footWarnText}>
                        当前档案已从其他来源安装同名技能，请先在「我的技能」中处理后再安装。
                      </span>
                    </div>
                    <div className={s.footActions}>
                      <Button type="button" variant="outline" size="sm" onClick={onClose}>
                        关闭
                      </Button>
                    </div>
                  </>
                ) : target.staleExpired ? (
                  <>
                    <div className={s.footLeft}>
                      <span className={s.footWarnText}>
                        本地目录缓存已过期，暂不可安装新技能，请联网刷新目录后再试。
                      </span>
                    </div>
                    <div className={s.footActions}>
                      <Button type="button" variant="outline" size="sm" onClick={onClose}>
                        关闭
                      </Button>
                    </div>
                  </>
                ) : hardBlocked ? (
                  <>
                    <div className={s.footLeft}>
                      <span className={s.footDangerText} data-testid="skill-hard-block-notice">
                        <SysShieldAlertIcon size={16} aria-hidden="true" />
                        安全扫描判定为高风险，已被社区安全策略拦阻，无法安装此技能。
                      </span>
                    </div>
                    <div className={s.footActions}>
                      <Button
                        type="button"
                        variant="solid"
                        tone="accent"
                        size="sm"
                        onClick={onClose}
                      >
                        放弃安装
                      </Button>
                    </div>
                  </>
                ) : needsRiskCheck ? (
                  <>
                    <div className={s.footLeft}>
                      <label className={s.riskConfirmLabel}>
                        <input
                          type="checkbox"
                          className={s.riskConfirmInput}
                          checked={riskChecked}
                          disabled={installing}
                          onChange={(event) => setRiskChecked(event.target.checked)}
                        />
                        <span>我已查看源码与上述提醒，确认来源可信后再安装</span>
                      </label>
                    </div>
                    <div className={s.footActions}>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={installing}
                        onClick={onClose}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        variant="solid"
                        tone="accent"
                        size="sm"
                        loading={installing}
                        disabled={!canInstall || installing}
                        onClick={() =>
                          onInstall &&
                          canInstall &&
                          void runAction(() => onInstall(target), "技能安装失败")
                        }
                      >
                        确认安装
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className={s.footLeft}>
                      <span>
                        目标档案：<strong>{profile}</strong> · 安装后可在「我的技能」随时停用或卸载
                      </span>
                    </div>
                    <div className={s.footActions}>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={installing}
                        onClick={onClose}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        variant="solid"
                        tone="accent"
                        size="sm"
                        loading={installing}
                        disabled={!canInstall || installing}
                        onClick={() =>
                          onInstall &&
                          canInstall &&
                          void runAction(() => onInstall(target), "技能安装失败")
                        }
                      >
                        确认安装
                      </Button>
                    </div>
                  </>
                )}
              </footer>
            </>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
