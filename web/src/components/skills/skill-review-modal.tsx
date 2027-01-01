import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CtrlCloseIcon } from "@hermes/icons";
import { Alert, Badge, Button, Dialog } from "@hermes/shared-ui";
import { formatOperationError } from "@/lib/error-normalizer";
import { isHttpStatus } from "@/lib/http-error";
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
import { SkillReviewFooter } from "./skill-review-footer";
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

  const modalSessionSeqRef = useRef(0);
  const scanSeqRef = useRef(0);
  const modalAbortRef = useRef<AbortController | null>(null);
  const userSelectedFileRef = useRef(false);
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

      const sessionSeq = modalSessionSeqRef.current;
      const signal = modalAbortRef.current?.signal;
      setFileCache((prev) => ({ ...prev, [filePath]: { status: "loading" } }));
      try {
        const result = await fetchSkillHubFilePreview(identifier, filePath, profile, signal);
        if (modalSessionSeqRef.current !== sessionSeq || signal?.aborted) return;
        setFileCache((prev) => ({
          ...prev,
          [filePath]: { status: "ready", result },
        }));
      } catch (error) {
        if (modalSessionSeqRef.current !== sessionSeq || signal?.aborted) return;
        if (isHttpStatus(error, 404)) {
          setFileCache((prev) => ({
            ...prev,
            [filePath]: {
              status: "error",
              message: "技能包内未找到该文件，可能已被移除或路径无效。",
            },
          }));
          return;
        }
        if (isHttpStatus(error, 405, 501)) {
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
            message: formatOperationError(error, "无法读取该文件内容"),
          },
        }));
      }
    },
    [profile],
  );

  const runScanOnly = useCallback(
    async (identifier: string) => {
      const sessionSeq = modalSessionSeqRef.current;
      const scanSeq = ++scanSeqRef.current;
      const signal = modalAbortRef.current?.signal;
      setRiskChecked(false);
      setScanState("loading");
      setScanError(null);
      try {
        const report = await fetchSkillHubScan(identifier, profile, signal);
        if (
          modalSessionSeqRef.current !== sessionSeq ||
          scanSeqRef.current !== scanSeq ||
          signal?.aborted
        ) {
          return;
        }
        setScan(report);
        setScanState("ready");
        setFindingsExpanded(report.findings.length > 0);
      } catch (error) {
        if (
          modalSessionSeqRef.current !== sessionSeq ||
          scanSeqRef.current !== scanSeq ||
          signal?.aborted
        ) {
          return;
        }
        if (isUnsupportedSkillReviewEndpointError(error)) {
          setScan(null);
          setScanState("unsupported");
        } else {
          setScan(null);
          setScanState("error");
          setScanError(formatOperationError(error, "静态安全扫描"));
        }
      }
    },
    [profile],
  );

  useEffect(() => {
    if (!open || !targetId) return;
    const sessionSeq = ++modalSessionSeqRef.current;
    const scanSeq = ++scanSeqRef.current;
    const controller = new AbortController();
    modalAbortRef.current = controller;
    userSelectedFileRef.current = false;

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

    void fetchSkillHubPreview(targetId, profile, controller.signal)
      .then((loadedPreview) => {
        if (modalSessionSeqRef.current !== sessionSeq || controller.signal.aborted) return;
        setPreview(loadedPreview);
        const skillMd = loadedPreview.skill_md ?? "";
        setFileCache((prev) => ({
          ...prev,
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
        }));
        setPreviewLoading(false);
      })
      .catch((reason) => {
        if (modalSessionSeqRef.current !== sessionSeq || controller.signal.aborted) return;
        setPreviewError(
          reason instanceof Error ? reason.message : "无法读取技能源码预览",
        );
        setPreviewLoading(false);
      });

    void fetchSkillHubScan(targetId, profile, controller.signal)
      .then((report) => {
        if (
          modalSessionSeqRef.current !== sessionSeq ||
          scanSeqRef.current !== scanSeq ||
          controller.signal.aborted
        ) {
          return;
        }
        setScan(report);
        setScanState("ready");
        setFindingsExpanded(report.findings.length > 0);
        if (report.findings.length > 0) {
          const first = report.findings[0]!;
          setActiveFindingId(first.id);
          if (first.file && first.file !== "SKILL.md" && !userSelectedFileRef.current) {
            void fetchSkillHubFilePreview(targetId, first.file, profile, controller.signal)
              .then((fileResult) => {
                if (modalSessionSeqRef.current !== sessionSeq || controller.signal.aborted) return;
                setFileCache((prev) => ({
                  ...prev,
                  [first.file]: { status: "ready", result: fileResult },
                }));
                if (fileResult.kind !== "legacy-unsupported" && !userSelectedFileRef.current) {
                  setActiveFile(first.file);
                }
              })
              .catch(() => {
                // Keep SKILL.md visible on transient error; finding rows remain clickable.
              });
          }
        }
      })
      .catch((reason) => {
        if (
          modalSessionSeqRef.current !== sessionSeq ||
          scanSeqRef.current !== scanSeq ||
          controller.signal.aborted
        ) {
          return;
        }
        if (isUnsupportedSkillReviewEndpointError(reason)) {
          setScan(null);
          setScanState("unsupported");
        } else {
          setScan(null);
          setScanState("error");
          setScanError(
            reason instanceof Error ? reason.message : "静态安全扫描失败",
          );
        }
      });

    return () => {
      controller.abort();
      if (modalAbortRef.current === controller) {
        modalAbortRef.current = null;
      }
      modalSessionSeqRef.current += 1;
      scanSeqRef.current += 1;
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
    userSelectedFileRef.current = true;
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
  const isDangerousVerdict = scan?.verdict === "dangerous";
  const needsRiskCheck =
    !hardBlocked && (requiresRiskAcknowledgement(scan) || scanState === "unsupported");
  const scanAllowsMutation = canInstallWithScanState(scan, scanState, riskChecked);
  const canInstall =
    Boolean(target) &&
    !target?.installed &&
    !target?.bundled &&
    !target?.hasNameConflict &&
    !target?.staleExpired &&
    scanAllowsMutation;
  const canUpdate =
    Boolean(target?.installed && target?.hasUpdate && !target?.bundled) &&
    scanAllowsMutation;

  const runAction = async (fn: () => Promise<void> | void, fallbackMsg: string) => {
    if (busy) return;
    setActionError(null);
    try {
      await fn();
    } catch (error) {
      setActionError(formatOperationError(error, fallbackMsg));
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
          data-tour="skills-review-modal"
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
                isDangerousVerdict={isDangerousVerdict}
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

              <SkillReviewFooter
                target={target}
                profile={profile}
                scan={scan}
                scanState={scanState}
                hardBlocked={hardBlocked}
                needsRiskCheck={needsRiskCheck}
                canInstall={canInstall}
                canUpdate={canUpdate}
                riskChecked={riskChecked}
                confirmUninstall={confirmUninstall}
                installing={installing}
                checkingUpdates={checkingUpdates}
                updating={updating}
                uninstalling={uninstalling}
                busy={busy}
                onRiskCheckedChange={setRiskChecked}
                onConfirmUninstallChange={setConfirmUninstall}
                onClose={onClose}
                onInstall={
                  onInstall
                    ? () => {
                        if (canInstall) void runAction(() => onInstall(target), "技能安装失败");
                      }
                    : undefined
                }
                onCheckUpdates={onCheckUpdates ? () => void onCheckUpdates() : undefined}
                onApplyUpdate={
                  onApplyUpdate
                    ? () => {
                        if (canUpdate) void runAction(() => onApplyUpdate(target), "技能更新失败");
                      }
                    : undefined
                }
                onUninstall={
                  onUninstall
                    ? () => void runAction(() => onUninstall(target), "技能卸载失败")
                    : undefined
                }
              />
            </>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
