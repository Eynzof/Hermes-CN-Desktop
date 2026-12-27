// 点击系统通知后切到通知对应的会话（#660）。
//
// 唤回窗口由 Rust 侧完成（show / unminimize / set_focus）；这里只负责路由。
// 审批卡片渲染在会话页里，切过去就能直接点「允许 / 拒绝」。

import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import type { NotificationActivationPayload } from "@/lib/runtime";

export function notificationTarget(payload: NotificationActivationPayload | null | undefined): string | null {
  if (payload?.kind === "background") return "/background";
  if (payload?.kind === "kanban") return "/kanban";
  const cronJob = typeof payload?.cronJob === "string" ? payload.cronJob.trim() : "";
  if (cronJob) return `/cron?job=${encodeURIComponent(cronJob)}`;
  const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
  return sessionId ? `/tasks/${encodeURIComponent(sessionId)}` : null;
}

export function NotificationActivationListener() {
  const navigate = useNavigate();
  // navigate 随路由变化换引用；放进 ref，只订阅一次，避免每次切页都重新
  // 挂 Tauri 监听（异步挂载期间可能漏掉点击事件）。
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => {
    const subscribe = window.hermesDesktop?.onNotificationActivated;
    if (typeof subscribe !== "function") return;
    return subscribe((payload) => {
      const target = notificationTarget(payload);
      if (target) navigateRef.current(target);
    });
  }, []);
  return null;
}
