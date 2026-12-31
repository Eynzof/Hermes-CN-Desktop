import { useEffect, useMemo, useRef } from "react";
import { DocFileIcon, DocFolderIcon } from "@hermes/icons";
import { Badge, Button, LoadingState } from "@hermes/shared-ui";
import {
  detectFileLanguage,
  formatByteSize,
  formatScanSeverityLabel,
  tokenizeCodeLine,
  translateScanCategory,
  type CodeTokenKind,
  type NormalizedSkillFileTree,
  type SkillFilePreviewResult,
  type SkillScanFinding,
} from "@/lib/skill-review";
import s from "./skill-review-modal.module.css";

export type SkillFileViewState =
  | { status: "loading" }
  | { status: "ready"; result: SkillFilePreviewResult }
  | { status: "error"; message: string };

export interface SkillReviewSourceViewerProps {
  fileTree: NormalizedSkillFileTree;
  totalFiles: number;
  activeFile: string;
  activeFileState: SkillFileViewState;
  previewError: string | null;
  findings: SkillScanFinding[];
  findingsByFile: Map<string, SkillScanFinding[]>;
  activeFindingId: string | null;
  hardBlocked: boolean;
  onSelectFile: (filePath: string) => void;
  onRetryFile: (filePath: string) => void;
}

function tokenClassName(kind: CodeTokenKind): string | undefined {
  switch (kind) {
    case "kw":
      return s.synKw;
    case "str":
      return s.synStr;
    case "cmt":
      return s.synCmt;
    case "num":
      return s.synNum;
    case "hd":
      return s.synHd;
    case "key":
      return s.synKey;
    default:
      return undefined;
  }
}

export function SkillReviewSourceViewer({
  fileTree,
  totalFiles,
  activeFile,
  activeFileState,
  previewError,
  findings,
  findingsByFile,
  activeFindingId,
  hardBlocked,
  onSelectFile,
  onRetryFile,
}: SkillReviewSourceViewerProps) {
  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const activeLang = detectFileLanguage(activeFile);

  const activeFileFindings = useMemo(
    () => findingsByFile.get(activeFile) ?? [],
    [activeFile, findingsByFile],
  );

  const activeFindingsByLine = useMemo(() => {
    const map = new Map<number, SkillScanFinding[]>();
    for (const f of activeFileFindings) {
      if (f.line > 0) {
        const list = map.get(f.line) ?? [];
        list.push(f);
        map.set(f.line, list);
      }
    }
    return map;
  }, [activeFileFindings]);

  useEffect(() => {
    if (activeFileState.status !== "ready" || activeFileState.result.kind !== "text") return;
    const container = codeScrollRef.current;
    if (!container) return;
    const focusedFinding =
      findings.find((f) => f.id === activeFindingId && f.file === activeFile) ??
      activeFileFindings[0];
    if (focusedFinding && focusedFinding.line > 0) {
      const lineEl = container.querySelector<HTMLElement>(
        `[data-code-line="${focusedFinding.line}"]`,
      );
      if (lineEl) {
        const desired =
          lineEl.offsetTop - Math.max(40, Math.round(container.clientHeight * 0.28));
        container.scrollTop = Math.max(0, desired);
        return;
      }
    }
    container.scrollTop = 0;
  }, [activeFile, activeFileFindings, activeFileState, activeFindingId, findings]);

  const sourceInfoLabel = useMemo(() => {
    if (activeFileState.status !== "ready") return activeLang;
    const res = activeFileState.result;
    if (res.kind === "text") {
      const lineCount = res.content ? res.content.split("\n").length : 0;
      return `${activeLang} · ${lineCount} 行 · ${formatByteSize(res.sizeBytes)}`;
    }
    if (res.kind === "binary") {
      return `二进制文件 · ${formatByteSize(res.sizeBytes)}`;
    }
    return activeLang;
  }, [activeFileState, activeLang]);

  const renderTreeFileButton = (filePath: string, nested: boolean) => {
    const displayName = nested ? filePath.split("/").slice(1).join("/") : filePath;
    const fileHits = findingsByFile.get(filePath) ?? [];
    const hasDanger =
      fileHits.some((h) => h.severity === "critical") || (hardBlocked && fileHits.length > 0);
    return (
      <button
        key={filePath}
        type="button"
        className={s.treeFile}
        role="treeitem"
        aria-selected={activeFile === filePath}
        data-nested={nested}
        data-active={activeFile === filePath}
        onClick={() => onSelectFile(filePath)}
      >
        <DocFileIcon size={12} className={s.treeFileIcon} aria-hidden="true" />
        <span className={s.treeFileName} title={filePath}>
          {displayName}
        </span>
        {fileHits.length > 0 ? (
          <span
            className={s.treeRiskBadge}
            data-level={hasDanger ? "danger" : "warn"}
            aria-label={`${fileHits.length} 项安全提醒`}
          >
            {fileHits.length}
          </span>
        ) : null}
      </button>
    );
  };

  const renderFileFindingsCards = (items: SkillScanFinding[]) => {
    if (items.length === 0) return null;
    return (
      <div className={s.noticePaneFindings}>
        {items.map((hit) => {
          const isDanger = hit.severity === "critical" || hardBlocked;
          return (
            <div key={hit.id} className={s.codeCallout}>
              <div className={s.codeCalloutHead}>
                <Badge tone={isDanger ? "danger" : "warning"} variant="soft" size="sm">
                  {formatScanSeverityLabel(hit.severity)}
                </Badge>
                <strong>{translateScanCategory(hit.category)}</strong>
                <span className={s.codeCalloutRule}>
                  {hit.file}
                  {hit.line > 0 ? `:${hit.line}` : ""}
                </span>
              </div>
              <p className={s.codeCalloutBody}>{hit.description}</p>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className={s.workspace}>
      <aside className={s.treePane} aria-label="技能包目录树">
        <div className={s.treeHead}>
          <span>目录文件</span>
          <span className={s.treeHeadCount}>{totalFiles} 个文件</span>
        </div>
        <div className={s.treeList} role="tree" aria-label="文件列表">
          {fileTree.rootFiles.map((filePath) => renderTreeFileButton(filePath, false))}
          {fileTree.folders.map((folder) => (
            <div key={folder.dir}>
              <div className={s.treeFolder}>
                <DocFolderIcon size={12} aria-hidden="true" />
                <span>{folder.dir}/</span>
              </div>
              {folder.files.map((filePath) => renderTreeFileButton(filePath, true))}
            </div>
          ))}
        </div>
      </aside>

      <section className={s.sourcePane} aria-label="只读源码预览">
        <div className={s.sourceHead}>
          <span className={s.sourcePath} title={activeFile}>
            {activeFile}
          </span>
          <div className={s.sourceMeta}>
            <span>{sourceInfoLabel}</span>
            <Badge tone="neutral" variant="outline" size="sm">
              只读
            </Badge>
          </div>
        </div>

        {activeFileState.status === "ready" &&
        activeFileState.result.kind === "text" &&
        activeFileState.result.truncated ? (
          <div className={s.truncatedStrip} role="note" data-testid="skill-preview-truncated">
            该文件超过 256 KB（共 {formatByteSize(activeFileState.result.sizeBytes)}
            ），当前仅展示前 256 KB 预览内容。
          </div>
        ) : null}

        <div className={s.codeScroll} ref={codeScrollRef}>
          {previewError && activeFile === "SKILL.md" ? (
            <div className={s.noticePane} role="alert">
              <h3 className={s.noticePaneTitle}>源码预览加载失败</h3>
              <p className={s.noticePaneText}>{previewError}</p>
            </div>
          ) : activeFileState.status === "loading" ? (
            <LoadingState variant="block" label={`正在读取 ${activeFile}…`} />
          ) : activeFileState.status === "error" ? (
            <div className={s.noticePane}>
              <h3 className={s.noticePaneTitle}>无法读取 {activeFile}</h3>
              <p className={s.noticePaneText}>{activeFileState.message}</p>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onRetryFile(activeFile)}
                >
                  重试读取
                </Button>
              </div>
              {renderFileFindingsCards(activeFileFindings)}
            </div>
          ) : activeFileState.result.kind === "binary" ? (
            <div className={s.noticePane} data-testid="skill-preview-binary">
              <h3 className={s.noticePaneTitle}>二进制文件不支持文本预览</h3>
              <p className={s.noticePaneText}>
                文件 <code>{activeFileState.result.file}</code>（大小{" "}
                {formatByteSize(activeFileState.result.sizeBytes)}）为二进制内容，已跳过文本渲染。
              </p>
              {renderFileFindingsCards(activeFileFindings)}
            </div>
          ) : activeFileState.result.kind === "legacy-unsupported" ? (
            <div className={s.noticePane} data-testid="skill-preview-legacy">
              <h3 className={s.noticePaneTitle}>当前内核版本仅预览 SKILL.md</h3>
              <p className={s.noticePaneText}>
                当前内核版本仅预览 <code>SKILL.md</code>，升级内核后可查看{" "}
                <code>{activeFile}</code> 等其他源码文件。静态安全扫描已完整覆盖包内所有文件。
              </p>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onSelectFile("SKILL.md")}
                >
                  返回查看 SKILL.md
                </Button>
              </div>
              {renderFileFindingsCards(activeFileFindings)}
            </div>
          ) : (
            <div>
              {(activeFileState.result.content || "").split("\n").map((line, index) => {
                const ln = index + 1;
                const lineHits = activeFindingsByLine.get(ln) ?? [];
                const hasDangerLine = lineHits.some(
                  (h) => h.severity === "critical" || hardBlocked,
                );
                const riskAttr =
                  lineHits.length > 0 ? (hasDangerLine ? "critical" : "medium") : undefined;
                const tokens = tokenizeCodeLine(line, activeLang);

                return (
                  <div key={ln}>
                    <div className={s.codeLine} data-code-line={ln} data-risk={riskAttr}>
                      <span className={s.codeLn}>{ln}</span>
                      <span className={s.codeText}>
                        {tokens.map((tok, tIdx) => {
                          const cls = tokenClassName(tok.kind);
                          return cls ? (
                            <span key={tIdx} className={cls}>
                              {tok.text}
                            </span>
                          ) : (
                            <span key={tIdx}>{tok.text}</span>
                          );
                        })}
                      </span>
                    </div>
                    {lineHits.map((hit) => {
                      const isDanger = hit.severity === "critical" || hardBlocked;
                      return (
                        <div
                          key={hit.id}
                          className={s.codeCalloutWrap}
                          data-tone={isDanger ? "danger" : "warn"}
                        >
                          <div className={s.codeCallout}>
                            <div className={s.codeCalloutHead}>
                              <Badge
                                tone={isDanger ? "danger" : "warning"}
                                variant="soft"
                                size="sm"
                              >
                                {formatScanSeverityLabel(hit.severity)}
                              </Badge>
                              <strong>{translateScanCategory(hit.category)}</strong>
                              <span className={s.codeCalloutRule}>
                                规则 {hit.ruleId} · 第 {ln} 行
                              </span>
                            </div>
                            <p className={s.codeCalloutBody}>{hit.description}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
