# 托管运行时

桌面端用一套独立的 [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) 网关服务本机所有托管档案。网关提供 REST、`/api/ws` 和消息平台服务。桌面窗口退出后，网关可以继续处理任务。

## 版本和连接模式

| 模式 | 启动与认证 | 版本检查 |
| --- | --- | --- |
| Managed | 桌面端负责安装、连接和启动，控制通道签发单次票据 | 发布版本至少为 `runtime-v1.0.3-cn.15`，且通过以下能力检查 |
| Local | 只连接已有本机服务。网关使用原生票据，显式外接 Dashboard 可从本机登记信息或页面获取会话令牌 | 保持外接兼容范围 |
| Remote | 使用用户配置的静态令牌或 OAuth 会话，按远端协议刷新凭据 | 保持远端兼容范围 |

发布标签使用 `runtime-v<kernelVersion>-cn.<runtimeRevision>`。同一内核版本下按数字比较修订号。通用兼容矩阵见 `compatibility/desktop-core.json`，托管最低要求由 `src/process/managed_gateway.rs` 单独检查。

桌面端在独立的临时目录设置 `HERMES_DESKTOP_MANAGED=1`，执行 `gateway tickets --probe`。发布版和本地源码构建都要满足以下条件。

- 协议为 1，支持 `interactive`、`native-http`、`native-profile-create` 和 `native-profile-registry`。
- `managed_lifecycle_revision >= 1`。
- `managed_capabilities` 包含 `host_state_isolation_v1` 和 `kanban_dispatch_freeze_v1`。

检查失败时，桌面端提示在「运行时管理」更新或重装内核。不会尝试其他启动命令。托管模式缺少票据客户端时，API 和 WebSocket 请求直接失败。

## 首次安装与重新连接

1. `src/bootstrap.rs` 解析托管根目录和当前档案。在跨进程生命周期锁内先探测已有网关，避免向运行中的版本目录覆盖 `web_dist`、技能或插件。
2. `src/process/lifecycle.rs` 通过本机控制通道核对服务目录、实例和操作系统进程身份。接入时验证与运行进程匹配的启动记录和可执行文件。记录缺失时，只有系统确认进程映像与安装记录一致且版本、能力均合格才能接入。若已安装内核不兼容，可先校验内置升级包，待网关空闲后受控替换。繁忙时推迟替换，无法验证或不兼容的进程不能继续接入。
3. 需要安装时优先使用 `static/bundled-runtime/` 中对应平台的清单和运行时包。包内资源缺失或用户发起更新时可从发布源下载。`src/process/runtime.rs` 校验平台、版本、清单签名、SHA-256 和解压路径，并在临时目录执行 `gateway --help` 和能力检查。成功后才发布安装记录。
4. 在启动前再次确认是否已有可连接的实例。只有确实需要新进程时，才执行托管内核的 `--profile default gateway run`。进程使用桌面端独立的 `HERMES_HOME` 和 `HERMES_GATEWAY_RUNTIME_DIR`，共享平台凭据锁目录，避免同一机器人被抢占。桌面端拒绝以全局 CLI 数据目录启动托管网关。
5. 服务地址取自已核验的控制通道。启动期间若另一个进程获得网关锁，桌面端重新核验获胜实例的身份、版本与能力，通过后才连接。系统恢复或网络恢复会唤醒状态轮询和监督任务，只有监督任务负责异常恢复。

## 档案、连接和消息平台

- `src/process/gateway_control.rs` 及 Windows 实现负责本机控制请求和签发票据。`src/process/ws_dialer.rs` 用宿主范围的交互票据打开主连接。HTTP 使用与档案匹配的单次票据。详见 [网关连接](gateway-connection-overhaul.md)。
- `src/commands/profiles.rs` 保存当前档案、更新目录、隔离预览设置并递增档案代次。换回原档案也会丢弃旧的 HTTP 响应。主 WebSocket、缓冲队列和确认游标保持不变。审批策略按会话设置，见 [会话级免审批](yolo-mode.md)。
- `src/gateway_telemetry.rs` 每 10 秒轮询一次 `/api/status`。托盘、后台服务页、退出确认和防休眠逻辑共用宿主状态。轮询省略档案参数，将各档案中的同一平台合并计数。切换档案保留宿主状态，切换后端才清除旧状态。单个档案的诊断和企业微信接入仍使用对应档案的票据。
- IM 接入核对保存凭据时的档案目录，对暂停服务的命名档案请求 `serve-profile`，再对目标目录请求 `reconcile-platforms`。只有核验过的网关可以接收指令。同步失败会告知用户配置已保存但应用未获确认。
- 启动群聊服务时复用现有网关。若内核尚未启动或自动重启已暂停，先通过受控重启恢复内核，再恢复当前档案并同步平台状态。

## 停止、替换与回滚

关闭桌面端和切换连接模式只断开本次连接。显式停止、重启、升级、回滚及需要独占数据的操作才走受控停止流程。桌面端先检查活动任务，按需要请求用户确认，核实进程身份后协调暂停、冻结看板调度、回收工作进程和退出。取消或中断时释放冻结状态。

`src/commands/runtime_manager.rs` 对下载、源码更新和回滚采用相同的发布顺序。更新检查和下载前都会拒绝低于最低版本的清单。先在独立目录验证候选内核，再协调停止，随后发布 `current.json` 并按需启动。回滚目标来自 `previousRuntimeVersion`，必须位于受管版本目录且通过相同的托管要求。即使当前处于离线状态，也不会发布不兼容的候选版本。

## 开发和发布验证

`pnpm tauri:dev` 默认从同级 `../Hermes-CN-Core` 安装本地开发内核。可用 `pnpm tauri:dev -- --source <路径>` 指定其他源码目录。开发安装脚本在写入记录前检查托管协议。单独运行浏览器和 E2E 使用的外部 Dashboard 不参与托管进程管理。

发布清单由 Core 工作流签名。桌面端使用内置公钥验证清单，私钥轮换时先部署信任新公钥的桌面端。打包与签名细节见 Core 的 `docs/RUNTIME_RELEASES.md`。macOS 和 Linux 发布冒烟脚本 `scripts/release-runtime-smoke.py` 在隔离目录解包，校验版本和能力，启动网关并使用两张独立票据请求 `/api/health` 与 `/api/version`。

运行 `pnpm run compatibility:check` 校验版本矩阵，运行 `pnpm run arch:check` 检查 Rust 和 TypeScript 通信模块的文件上限与禁用符号。完整本地验证使用 `pnpm verify` 和 `cargo test --all-features`。
