import { Alert, Badge, Button, Dialog } from "@hermes/shared-ui";
import { CtrlCloseIcon, SysShieldAlertIcon, SysWarnIcon } from "@hermes/icons";
import {
  SURFACE_DELTA_LABELS,
  capabilityLabel,
  scanCategoryLabel,
  translateCapabilityDescription,
  translateConsentDeltaLine,
  translateScanFindingDescription,
  translateScanSeverity,
  type PluginReviewPrompt,
} from "./plugin-model";
import s from "./plugins-dialogs.module.css";

export interface PluginReviewDialogProps {
  prompt: PluginReviewPrompt | null;
  busy: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (prompt: PluginReviewPrompt) => void;
}

export function PluginReviewDialog({
  prompt,
  busy,
  error,
  onCancel,
  onConfirm,
}: PluginReviewDialogProps) {
  if (!prompt) return null;

  const isInstall = prompt.mode === "install";
  const verb = isInstall ? "安装" : "更新";

  if (prompt.kind === "consent") {
    const deltaEntries = Object.entries(prompt.delta ?? {}).filter(
      ([, items]) => items.length > 0,
    );
    const declaredCaps = prompt.declaredCapabilities ?? [];
    const fallbackLines =
      deltaEntries.length === 0 && declaredCaps.length === 0 ? prompt.deltaLines : [];

    return (
      <Dialog.Root
        open
        onOpenChange={(next) => {
          if (!next && !busy) onCancel();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content
            className={s.dialog}
            aria-describedby={undefined}
            data-testid="plugin-review-dialog"
            onEscapeKeyDown={(event) => {
              if (busy) event.preventDefault();
            }}
            onInteractOutside={(event) => {
              if (busy) event.preventDefault();
            }}
          >
            <div className={s.dialogHead}>
              <Dialog.Title asChild>
                <h2 className={s.dialogTitle}>确认新增权限与能力</h2>
              </Dialog.Title>
              <button
                type="button"
                className={s.dialogClose}
                onClick={onCancel}
                disabled={busy}
                aria-label="关闭"
              >
                <CtrlCloseIcon size={16} />
              </button>
            </div>

            <div className={s.dialogBody}>
              <Alert tone="warning" icon={<SysWarnIcon size={16} />} title="需要你的明确授权">
                {verb}插件 <strong>{prompt.displayName}</strong> 将引入以下新增能力或依赖。当前尚未写入任何变更，请确认后再继续。
              </Alert>

              {deltaEntries.length > 0 ? (
                <ul className={s.reviewList}>
                  {deltaEntries.map(([surface, items]) => (
                    <li key={surface} className={s.reviewItem}>
                      <div className={s.reviewItemHead}>
                        <span className={s.reviewItemTitle}>
                          {SURFACE_DELTA_LABELS[surface] ?? surface}
                        </span>
                        <Badge size="sm" tone="warning">
                          +{items.length}
                        </Badge>
                      </div>
                      <p className={s.reviewItemDesc}>
                        {items
                          .map((item) =>
                            surface === "capabilities" ? capabilityLabel(item) : item,
                          )
                          .join("、")}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : null}

              {declaredCaps.length > 0 ? (
                <ul className={s.reviewList}>
                  {declaredCaps.map((capId) => {
                    const desc = translateCapabilityDescription(
                      capId,
                      prompt.capabilityDescriptions?.[capId],
                    );
                    return (
                      <li key={capId} className={s.reviewItem}>
                        <div className={s.reviewItemHead}>
                          <span className={s.reviewItemTitle}>{capabilityLabel(capId)}</span>
                          <span className={s.reviewItemMeta}>{capId}</span>
                        </div>
                        {desc ? <p className={s.reviewItemDesc}>{desc}</p> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}

              {fallbackLines.length > 0 ? (
                <ul className={s.reviewList}>
                  {fallbackLines.map((line) => (
                    <li key={line} className={s.reviewItem}>
                      <p className={s.reviewItemDesc}>
                        {translateConsentDeltaLine(line, capabilityLabel)}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : null}

              {deltaEntries.length === 0 &&
              declaredCaps.length === 0 &&
              fallbackLines.length === 0 &&
              prompt.message ? (
                <p className={s.intro}>{prompt.message}</p>
              ) : null}

              {error ? <Alert tone="danger">{error}</Alert> : null}
            </div>

            <div className={s.dialogFoot}>
              <Button variant="outline" size="md" onClick={onCancel} disabled={busy}>
                取消
              </Button>
              <Button
                variant="solid"
                tone="accent"
                size="md"
                loading={busy}
                onClick={() => onConfirm(prompt)}
              >
                同意并继续{verb}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  const isDangerous = prompt.verdict.toLowerCase() === "dangerous";

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className={s.dialog}
          aria-describedby={undefined}
          data-testid="plugin-review-dialog"
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <div className={s.dialogHead}>
            <Dialog.Title asChild>
              <h2 className={s.dialogTitle}>
                {isDangerous ? "安全扫描已拦截此插件" : "安全扫描提示需确认"}
              </h2>
            </Dialog.Title>
            <button
              type="button"
              className={s.dialogClose}
              onClick={onCancel}
              disabled={busy}
              aria-label="关闭"
            >
              <CtrlCloseIcon size={16} />
            </button>
          </div>

          <div className={s.dialogBody}>
            <Alert
              tone={isDangerous ? "danger" : "warning"}
              icon={isDangerous ? <SysShieldAlertIcon size={16} /> : <SysWarnIcon size={16} />}
              title={isDangerous ? "检测到高风险行为，已阻止变更" : "检测到需人工确认的代码特征"}
            >
              {isDangerous
                ? `插件 ${prompt.displayName} 触发了高风险安全规则，系统已拦截本次${verb}，本机插件未被修改。`
                : `插件 ${prompt.displayName} 触发了谨慎提示项，当前尚未完成${verb}。请核对以下扫描结果，仅在信任该来源时继续。`}
            </Alert>

            {prompt.findings.length > 0 ? (
              <ul className={s.reviewList}>
                {prompt.findings.map((finding, idx) => (
                  <li
                    key={`${finding.file}-${finding.line}-${finding.pattern_id ?? idx}`}
                    className={s.reviewItem}
                  >
                    <div className={s.reviewItemHead}>
                      <Badge
                        size="sm"
                        tone={
                          finding.severity.toLowerCase() === "dangerous" ||
                          finding.severity.toLowerCase() === "critical" ||
                          finding.severity.toLowerCase() === "high"
                            ? "danger"
                            : "warning"
                        }
                      >
                        {scanCategoryLabel(finding.category, finding.severity)}
                      </Badge>
                      <Badge size="sm" variant="outline">
                        {translateScanSeverity(finding.severity)}
                      </Badge>
                      {finding.file ? (
                        <span className={s.reviewItemMeta}>
                          {finding.file}
                          {finding.line > 0 ? `:${finding.line}` : ""}
                        </span>
                      ) : null}
                    </div>
                    <p className={s.reviewItemDesc}>
                      {translateScanFindingDescription(finding.description)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : prompt.message ? (
              <pre className={s.reviewRawDetail}>{prompt.message}</pre>
            ) : null}

            {error ? <Alert tone="danger">{error}</Alert> : null}
          </div>

          <div className={s.dialogFoot}>
            {isDangerous ? (
              <Button variant="solid" tone="neutral" size="md" onClick={onCancel}>
                知道了
              </Button>
            ) : (
              <>
                <Button variant="outline" size="md" onClick={onCancel} disabled={busy}>
                  取消
                </Button>
                <Button
                  variant="solid"
                  tone="warning"
                  size="md"
                  loading={busy}
                  onClick={() => onConfirm(prompt)}
                >
                  信任来源并继续{verb}
                </Button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
