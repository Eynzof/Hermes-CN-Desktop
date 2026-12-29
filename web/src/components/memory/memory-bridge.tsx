import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ImRefreshIcon } from "@hermes/icons";
import { Alert, Button, Dialog, LoadingState } from "@hermes/shared-ui";
import {
  profileLabel,
  useBridgeActions,
  useBridgeDiscovery,
  useBridgeProfiles,
  useBridgeStatus,
  useLocalMemoryBridge,
} from "@/hooks/use-memory-bridge";
import { useProfileSwitchGeneration } from "@/lib/session-profile";
import type {
  BridgeFile,
  BridgePreview,
  ExternalMemoryBridge,
  MemoryAgent,
} from "@/lib/tauri-bridge-parts/external-memory";
import { MemoryBridgeHandoff } from "./memory-bridge-handoff";
import hub from "@/components/settings/capability-hub.module.css";
import s from "./memory-bridge.module.css";

const labels: Record<MemoryAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini / Antigravity",
  workbuddy: "WorkBuddy",
  pi: "Pi",
  hermes: "官方版 Hermes",
  codexSqlite: "Codex SQLite",
  dsh: "DSH",
  doubao: "豆包工作",
};

const disabledReason = "跨工具记忆仅在桌面端本机托管模式可用。远程和外接模式不会探测这台电脑。";
const revokeNote =
  "断开只清除此档案的镜像和授权。已写入 USER.md 或 MEMORY.md 的摘要请在「内置记忆」管理，历史对话需单独清理，已发给模型服务商的内容无法撤回。";

function FileLabel({ file }: { file: BridgeFile }) {
  return (
    <span className={s.file}>
      <span>{file.name}</span>
      {file.mtime > 0 && (
        <span className={hub.rowSub}>
          {file.size.toLocaleString("zh-CN")} 字节 · {new Date(file.mtime).toLocaleString("zh-CN")}
          {file.truncated && " · 已截断"}
        </span>
      )}
      {file.reason && <span className={s.issue}>{file.reason}</span>}
    </span>
  );
}

export function MemoryBridgePage() {
  const api = useLocalMemoryBridge();
  return api ? <ProfilePicker api={api} /> : <Alert>{disabledReason}</Alert>;
}

function ProfilePicker({ api }: { api: ExternalMemoryBridge }) {
  const { active, preferred, names, loading } = useBridgeProfiles();
  const generation = useProfileSwitchGeneration();
  const { state } = useLocation();
  const [picked, setPicked] = useState<string | null>(() =>
    typeof state?.profile === "string" ? state.profile : null,
  );
  const profile = picked && names.includes(picked) ? picked : preferred;
  if (loading) return <LoadingState variant="page" label="正在核对档案…" />;
  return (
    <ProfileBridge
      key={[generation, active, profile].join("/")}
      api={api}
      profile={profile}
      active={active}
      names={names}
      setPicked={setPicked}
    />
  );
}

interface ProfileProps {
  profile: string;
  api: ExternalMemoryBridge;
  active: string;
  names: string[];
  setPicked: (profile: string) => void;
}

function ProfileBridge({ api, profile, active, names, setPicked }: ProfileProps) {
  const current = useBridgeStatus(api, active);
  const status = useBridgeStatus(api, profile, true);
  const discovery = useBridgeDiscovery(api, profile);
  const { perform, update, busy, error } = useBridgeActions(api, profile);
  const [expanded, setExpanded] = useState<MemoryAgent | null>(null);
  const [files, setFiles] = useState<BridgeFile[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<BridgePreview | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const grants = status.data?.files ?? [];
  const orphan = status.data?.orphanedClone;
  const locked = busy || inspecting || status.isFetching || discovery.isFetching || current.isFetching;
  const blocked = locked || status.isError;
  const agents = discovery.data?.agents ?? [];

  function reset() {
    setExpanded(null);
    setSelected([]);
    setFiles([]);
    setPreview(null);
  }

  function expand(agent: MemoryAgent) {
    reset();
    if (expanded === agent) return;
    void perform(
      () => api.files(profile, agent),
      (items) => {
        setFiles(items);
        setExpanded(agent);
      },
    );
  }

  function disconnect() {
    void update(() => api.disconnect(profile), reset);
  }

  if (discovery.data && !discovery.data.enabled) return <Alert>{disabledReason}</Alert>;
  if (discovery.isPending || status.isPending) return <LoadingState variant="page" label="正在检查本机工具…" />;
  return (
    <div className={hub.page}>
      <div className={s.line}>
        <div className={hub.rowText}>
          <h2 className={hub.cardTitle}>让助手了解你在其他工具中的偏好</h2>
          <p className={hub.cardSub}>仅为选定档案保存脱敏副本。启动和切回窗口时检查变化，不改动原文件。</p>
        </div>
        <label className={s.option}>
          目标档案
          <select
            className={s.select}
            value={profile}
            disabled={locked}
            onChange={(e) => setPicked(e.target.value)}
          >
            {names.map((name) => (
              <option key={name} value={name}>
                {profileLabel(name)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {profile !== active && current.data?.orphanedClone && (
        <Alert>
          当前档案「{profileLabel(active)}」有未授权的克隆镜像。
          <Button variant="plain" size="sm" disabled={locked} onClick={() => setPicked(active)}>
            切到该档案处理
          </Button>
        </Alert>
      )}
      <section className={hub.card} aria-label="连接管理">
        <div className={s.line}>
          <div>
            <h3 className={hub.cardTitle}>
              {orphan ? "发现未授权的克隆镜像" : grants.length ? "已连接 " + grants.length + " 个文件" : "尚未连接"}
            </h3>
            <p className={hub.cardSub}>
              {status.data?.syncedAt
                ? "上次同步 " + new Date(status.data.syncedAt).toLocaleString("zh-CN")
                : "选择下面的工具，再勾选需要预览的文件。"}
            </p>
          </div>
          <div className={hub.rowActions}>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<ImRefreshIcon size={12} />}
              disabled={locked}
              onClick={() => {
                reset();
                void status.refetch();
                void discovery.refetch();
              }}
            >
              立即刷新
            </Button>
            {!!grants.length && (
              <Button size="sm" variant="outline" disabled={blocked} onClick={disconnect}>
                断开并清除镜像
              </Button>
            )}
          </div>
        </div>
        {orphan && (
          <div className={s.line}>
            <span className={hub.rowText}>
              此档案没有独立授权，已暂停同步。可以直接清除，或在下方重新选择文件，确认后替换副本。
            </span>
            <Button size="sm" variant="outline" onClick={disconnect} disabled={blocked}>
              清除孤立镜像
            </Button>
          </div>
        )}
        {grants.map((file) => (
          <div className={hub.row} key={file.fileId}>
            <span>{labels[file.agent]}</span>
            <FileLabel file={file} />
            <Button
              size="sm"
              variant="plain"
              disabled={blocked}
              aria-label={"断开 " + file.name}
              onClick={() => void update(() => api.remove(profile, file.fileId), reset)}
            >
              断开此文件
            </Button>
          </div>
        ))}
        {grants.some((file) => !file.reason) && (
          <MemoryBridgeHandoff
            api={api}
            profile={profile}
            disabled={blocked}
            inspecting={inspecting}
            setInspecting={setInspecting}
          />
        )}
        {(!!grants.length || orphan) && <p className={hub.rowSub}>{revokeNote}</p>}
      </section>
      {(status.isError || discovery.isError) && (
        <Alert tone="danger">{String(status.error || discovery.error)}。请立即刷新后重试。</Alert>
      )}
      {error && !preview && (
        <div role="alert" className={s.issue}>
          {error}
        </div>
      )}

      <section className={hub.card} aria-label="本机工具">
        <div>
          <h3 className={hub.cardTitle}>本机工具</h3>
          <p className={hub.cardSub}>发现时只检查固定路径。展开后显示文件名和大小，点击预览才会读取所选内容。</p>
        </div>
        {!agents.length && !discovery.isError && <div className={hub.cardSoft}>暂未发现支持的本地工具。</div>}
        {agents.map((agent) => {
          const cloud = agent === "doubao";
          const unavailable = cloud || agent === "dsh" || agent === "codexSqlite";
          const open = expanded === agent;
          return (
            <div key={agent} className={s.agent}>
              <div className={s.line}>
                {unavailable ? (
                  <strong>{labels[agent]}</strong>
                ) : (
                  <button
                    type="button"
                    className={s.expand}
                    aria-expanded={open}
                    disabled={blocked}
                    onClick={() => expand(agent)}
                  >
                    <strong>{labels[agent]}</strong>
                    <span>{open ? "收起" : agent === "hermes" ? "仅桥接记忆" : "查看可选文件"}</span>
                  </button>
                )}
                {agent === "hermes" && (
                  <Link className={s.link} to="/config-migration">
                    完整迁移
                  </Link>
                )}
              </div>
              {unavailable && (
                <div className={hub.rowSub}>
                  {cloud
                    ? "已检测到，但记忆不在可读取的本地文件中。可在「内置记忆」手动粘贴摘要。"
                    : "已检测到，暂无可直接读取的纯文本记忆文件。"}
                </div>
              )}
              {open && (
                <div className={s.files}>
                  {!files.length && <span className={hub.rowSub}>暂无可新增的纯文本记忆文件。</span>}
                  {files.map((file) => (
                    <label key={file.fileId} className={s.option}>
                      <input
                        type="checkbox"
                        disabled={blocked}
                        checked={selected.includes(file.fileId)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, file.fileId]
                              : selected.filter((id) => id !== file.fileId),
                          )
                        }
                      />
                      <FileLabel file={file} />
                    </label>
                  ))}
                  {!!files.length && (
                    <div className={s.line}>
                      <span className={hub.rowSub}>每个文件最多 64 KB，每个工具最多 256 KB。</span>
                      <Button
                        size="sm"
                        variant="solid"
                        tone="accent"
                        disabled={blocked || !selected.length}
                        onClick={() => void perform(() => api.preview(profile, selected), setPreview)}
                      >
                        预览所选文件 · {selected.length}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </section>
      {preview && (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open && !busy) setPreview(null);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay />
            <Dialog.Content size="lg">
              <Dialog.Header>
                <Dialog.Title className={hub.cardTitle}>确认连接到「{profileLabel(profile)}」</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body className={s.preview}>
                <Dialog.Description className={s.description}>
                  以下内容已在本机脱敏，请核对是否有遗漏。
                  <strong>Hermes 读取的内容会发送给当前配置的模型服务商。</strong>
                  确认后会同步这些文件的后续变化。
                  {orphan && "此操作将替换未授权的克隆镜像。"}
                </Dialog.Description>
                {preview.files.map((file) => (
                  <div key={file.fileId}>
                    <FileLabel file={file} />
                    {file.content !== null && <pre className={s.summary}>{file.content || "空文件"}</pre>}
                  </div>
                ))}
                {error && (
                  <div role="alert" className={s.issue}>
                    {error}
                  </div>
                )}
              </Dialog.Body>
              <Dialog.Footer>
                <Dialog.Close asChild>
                  <Button variant="outline" disabled={busy}>
                    返回选择
                  </Button>
                </Dialog.Close>
                <Button
                  variant="solid"
                  tone="accent"
                  disabled={blocked || !preview.previewId}
                  onClick={() => {
                    const id = preview.previewId;
                    if (id) void update(() => api.connect(profile, id), reset);
                  }}
                >
                  确认连接
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </div>
  );
}
