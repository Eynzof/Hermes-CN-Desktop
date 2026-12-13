# Windows arm64（aarch64-pc-windows-msvc）

Desktop 壳和内置内核 runtime 都可以出原生 arm64。默认不构建，发布流程与原来四个平台完全一样；要出 arm64 包时在 `release-desktop` 里选 `windows_arm64`。

## 构建

`release-desktop` 的 `windows_arm64` 输入：

| 取值 | 构建 | 内置 runtime | 适用 |
| --- | --- | --- | --- |
| `off`（默认） | 不构建 arm64 | — | 现行发布 |
| `native` | `windows-11-arm` runner 原生编译 arm64 壳 | `hermes-agent-cn-runtime-win32-arm64`（`bundled_runtime_tag` 必须带 `<channel>-win32-arm64.json`） | 目标路线 |
| `x64-runtime` | 同上 | `hermes-agent-cn-runtime-win32-x64`，在 Windows 11 的 Prism 仿真下运行 | 过渡：Core 还没发布 arm64 runtime 时 |

- 构建矩阵由 preflight 生成；arm64 项用 `desktop_arch=arm64`，`runtime_arch` 按上表取值。
- `x64-runtime` 在编译时设 `HERMES_RUNTIME_ARCH_OVERRIDE=x64`，`src/process/runtime.rs` 的 `current_arch()` 因此对 runtime 清单、可执行文件名、安装记录都用 `x64`。这个变量只对 Windows arm64 目标生效。
- ring 编译 `aarch64-pc-windows-msvc` 需要 clang，工作流会检查 runner 上的 LLVM。
- 产物：`Hermes Agent CN Desktop_<版本>_arm64-setup.exe`（NSIS，带 Tauri 更新签名 `.sig`）和 `Hermes.Agent.CN.Desktop_<版本>_arm64-windows-portable.zip`。
- 选了 arm64 时 `windows/aarch64` 成为必需的 release 平台：`finalize-release-record.mjs` 通过 `HERMES_RELEASE_EXTRA_TARGETS` 要求 5 个 fragment。

## 更新

- 壳更新：Tauri 按 `{{target}}/{{arch}}` 请求，arm64 壳是 `windows/aarch64`，release id 为 `desktop-<版本>-windows-aarch64`，热更新服务按 `channel/target/arch` 查 D1，和 x64 互不影响。
- runtime 更新：arm64 壳（`native`）请求 `<channel>-win32-arm64.json`；`x64-runtime` 壳仍请求 `<channel>-win32-x64.json`。
- 现在在 arm64 设备上装 x64 安装包的用户，壳本身是 x64，会继续收到 x64 更新，不会自动换成 arm64；需要的话由热更新服务另行引导，或让用户手动下载 arm64 安装包。

## 已知限制

- WebView2：Windows 11 arm64 自带 arm64 WebView2；安装器的 bootstrapper 与架构无关。
- Authenticode：和 x64 一样可选，目前不签。
- 原生 arm64 runtime 缺少本地 Whisper 语音识别和 PDF/Office 转换，见 Hermes-CN-Core `docs/windows-arm64-runtime.md`。
- CI 只能在 `windows-11-arm` runner 上编译和冒烟，没有在真实 Snapdragon 设备上做过界面验收。
