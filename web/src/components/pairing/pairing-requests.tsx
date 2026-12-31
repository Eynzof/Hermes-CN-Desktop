import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ImPairingIcon } from "@hermes/icons";
import type { PairingUser } from "@hermes/protocol";
import {
  ReloadRefusedError,
  RemotePairingBlockedError,
  useApprovePairing,
  usePairing,
} from "@/hooks/use-pairing";
import { isHttpStatus } from "@/lib/http-error";
import { runtime } from "@/lib/runtime";
import {
  captureWriteFence,
  isFenceAbortError,
  isWriteFenceValid,
  subscribeRuntimeChanged,
} from "@/lib/write-fence";
import s from "./pairing-requests.module.css";

function getIsRemoteSnapshot(): boolean {
  return runtime.isRemote();
}

const displayName = (user: PairingUser) => user.user_name?.trim() || "没有显示名字的人";

function ageText(minutes: number): string {
  return minutes < 1 ? "刚刚" : `${minutes} 分钟前`;
}

export function approveErrorText(error: Error, platform: string): string {
  if (error instanceof RemotePairingBlockedError || isFenceAbortError(error)) {
    return error.message;
  }
  if (error instanceof ReloadRefusedError) {
    return `没能允许：现在连着的 Hermes 不让桌面端更新名单，它多半不是由桌面端启动的。请对方把配对码发给你，再在启动它的那台电脑的终端里执行：hermes pairing approve ${platform} 配对码`;
  }
  return isHttpStatus(error, 404)
    ? "这条申请已经过期（申请 1 小时内有效）。请对方再发一条消息，会重新出现在这里。"
    : "没能允许，请稍后再试。如果一直不行，重启 Hermes 后再点。";
}

/** 逐个允许陌生人使用机器人。任何走内核配对的消息平台都能用。 */
export function PairingRequests({ platform, platformLabel }: { platform: string; platformLabel: string }) {
  const pairing = usePairing(platform);
  const approve = useApprovePairing(platform);
  const isRemote = useSyncExternalStore(
    subscribeRuntimeChanged,
    getIsRemoteSnapshot,
    getIsRemoteSnapshot,
  );
  const [allowed, setAllowed] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const pending = pairing.data?.pending ?? [];
  const approved = pairing.data?.approved ?? [];
  const pendingRequestId =
    typeof approve.variables === "string" ? approve.variables : approve.variables?.requestId;

  const allow = (requestId: string, name: string) => {
    if (isRemote) return;
    const originFence = captureWriteFence(() => mountedRef.current);
    setAllowed(null);
    approve.mutate(
      { requestId, fence: originFence },
      {
        onSuccess: () => {
          if (isWriteFenceValid(originFence)) setAllowed(name);
        },
      },
    );
  };

  return (
    <section className={s.panel} aria-label={`${platformLabel}使用申请`}>
      <div className={s.head}>
        <b>{pending.length ? `${pending.length} 个人在等你允许` : "谁在等你允许"}</b>
        <span>允许后，对方可以让 Hermes 在这台电脑上做事。只允许你认识、信得过的人。</span>
      </div>
      {isRemote ? (
        <p className={s.empty} role="status" data-testid="pairing-remote-readonly">
          当前已连接远程 Hermes，本页仅查看待处理申请，不会修改远程服务器；如需批准请在远程主机或已鉴权的网页端操作。
        </p>
      ) : null}
      {pairing.isError ? <p className={s.error} role="alert">暂时读不到申请，正在自动重试。</p> : null}
      {pending.length ? (
        <ul className={s.list}>
          {pending.map((item) => {
            const name = displayName(item);
            const busy = approve.isPending && pendingRequestId === item.request_id;
            return (
              <li key={item.request_id}>
                <div className={s.who}>
                  <b title={name}>{name}</b>
                  <span>想和 Hermes 对话 · {ageText(item.age_minutes)} · 编号末尾 <code>{item.user_id.slice(-6)}</code></span>
                </div>
                <button
                  className={s.allow}
                  type="button"
                  onClick={() => allow(item.request_id, name)}
                  disabled={isRemote || approve.isPending}
                  aria-label={`允许 ${name}`}
                >
                  <ImPairingIcon size={16} aria-hidden="true" />{busy ? "正在允许…" : "允许"}
                </button>
              </li>
            );
          })}
        </ul>
      ) : pairing.isSuccess ? (
        <p className={s.empty}>现在没有人在等。别人第一次在{platformLabel}里私聊机器人，就会出现在这里。</p>
      ) : null}
      {allowed ? <p className={s.done} role="status">已允许 {allowed}。请对方再发一条消息，就能收到回复。</p> : null}
      {approve.error ? <p className={s.error} role="alert">{approveErrorText(approve.error, platform)}</p> : null}
      {approved.length ? <p className={s.approved}>已经允许：{approved.map(displayName).join("、")}</p> : null}
    </section>
  );
}
