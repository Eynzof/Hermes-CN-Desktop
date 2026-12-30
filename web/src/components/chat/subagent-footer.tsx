import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@hermes/shared-ui";
import type { useSubagentControl } from "@/hooks/use-gateway";
import { humanizeGatewayError } from "@/lib/gateway-result";
import panelStyles from "./subagent-panel.module.css";
import s from "./subagent-footer.module.css";

export type SubagentControlContextValue = Partial<
  Pick<ReturnType<typeof useSubagentControl>, "steer" | "stop" | "stopAll">
> & {
  openDetail?: (subagentId: string) => void;
};

export const SubagentControlContext = createContext<SubagentControlContextValue | null>(null);

export function SubagentFooter({
  id,
  showControls,
  acceptingSteer,
  leading,
  onOpenDetail,
}: {
  id: string;
  showControls: boolean;
  acceptingSteer?: boolean;
  leading?: ReactNode;
  onOpenDetail?: () => void;
}) {
  const controls = useContext(SubagentControlContext);
  const [steerText, setSteerText] = useState("");
  const [steerPending, setSteerPending] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [stopping, setStopping] = useState(false);
  const actionSeqRef = useRef(0);

  useEffect(
    () => () => {
      actionSeqRef.current += 1;
    },
    [],
  );

  // Reset transient stop/steer state when the child exits running (e.g. completes/fails
  // before later being resumed via subagent.continue) or when the card id changes.
  useEffect(() => {
    if (!showControls) {
      actionSeqRef.current += 1;
      setStopping(false);
      setPending(false);
      setSteerPending(false);
      setNotice("");
    }
  }, [showControls]);

  useEffect(() => {
    actionSeqRef.current += 1;
    setStopping(false);
    setPending(false);
    setSteerPending(false);
    setSteerText("");
    setNotice("");
  }, [id]);

  const canControl = showControls && Boolean(controls?.steer && controls?.stop);
  const handleOpenDetail =
    onOpenDetail ?? (controls?.openDetail ? () => controls.openDetail!(id) : undefined);
  if (!leading && !canControl && !handleOpenDetail) return null;

  const steerBlocked = acceptingSteer === false;

  const submitSteer = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = steerText.trim();
    if (!controls?.steer || !trimmed || steerPending || stopping || steerBlocked) return;
    const seq = (actionSeqRef.current += 1);
    setSteerPending(true);
    try {
      const result = await controls.steer(id, trimmed);
      if (actionSeqRef.current !== seq) return;
      if (result.status === "queued") {
        setSteerText("");
        setNotice("插话已排队，将在下一轮工具边界生效。");
      } else {
        setNotice("插话未送达，子任务可能已结束。");
      }
    } catch (error) {
      if (actionSeqRef.current !== seq) return;
      setNotice(humanizeGatewayError(error));
    } finally {
      if (actionSeqRef.current === seq) setSteerPending(false);
    }
  };

  const stop = async () => {
    if (!controls?.stop) return;
    const seq = (actionSeqRef.current += 1);
    setPending(true);
    try {
      const result = await controls.stop(id);
      if (actionSeqRef.current !== seq) return;
      setNotice(result.found ? "正在停止，等子任务退出…" : "子任务已经结束或离线。");
      setStopping(result.found);
    } catch (error) {
      if (actionSeqRef.current !== seq) return;
      setNotice(humanizeGatewayError(error));
    } finally {
      if (actionSeqRef.current === seq) setPending(false);
    }
  };

  return (
    <div className={panelStyles.controls}>
      {canControl ? (
        <form className={s.steerForm} onSubmit={(event) => void submitSteer(event)}>
          <input
            type="text"
            className={s.steerInput}
            value={steerText}
            onChange={(event) => setSteerText(event.target.value)}
            placeholder={steerBlocked ? "子任务即将收尾，暂不接受插话" : "插话纠偏…"}
            aria-label="给子任务插话纠偏"
            disabled={steerPending || stopping || steerBlocked}
          />
          <Button
            type="submit"
            size="xs"
            variant="outline"
            disabled={!steerText.trim() || steerPending || stopping || steerBlocked}
          >
            {steerPending ? "发送中…" : "插话"}
          </Button>
        </form>
      ) : null}
      <div className={panelStyles.controlRow}>
        {leading ? <div className={panelStyles.controlLeading}>{leading}</div> : null}
        {canControl || handleOpenDetail ? (
          <div className={panelStyles.controlButtons}>
            {handleOpenDetail ? (
              <Button size="xs" variant="ghost" onClick={handleOpenDetail}>
                完整对话 ↗
              </Button>
            ) : null}
            {canControl ? (
              <Button
                size="xs"
                variant="outline"
                tone="danger"
                disabled={pending || stopping}
                aria-label={stopping ? "正在停止…" : "停止子任务"}
                onClick={() => void stop()}
              >
                {stopping ? "正在停止…" : "停止"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {canControl && (notice || steerBlocked) ? (
        <p className={panelStyles.controlNotice} role="status">
          {notice || "当前子任务正在收尾，暂不接受插话。"}
        </p>
      ) : null}
    </div>
  );
}
