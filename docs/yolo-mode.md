# 会话级免审批

托管网关同时服务多个档案和消息平台。桌面端启动网关时移除 `HERMES_YOLO_MODE`，切换档案也不会修改网关进程的环境变量。

在当前会话的审批控件中切换免审批。前端通过 `config.set` 修改当前会话的 `yolo` 设置，并通过 `session.info`、`session.resume` 同步生效状态。切换免审批无需重启内核或重连 WebSocket。

全局 IPC 查询保留兼容响应，写入会返回会话级操作提示。外接服务的审批策略由对应服务管理。

- 会话控件位于 `web/src/components/chat/approval/session-yolo-toggle.tsx`。
- 托管进程环境由 `src/process/managed_gateway.rs` 设置。
- 全局 IPC 兼容响应见 `src/commands/yolo.rs`。
