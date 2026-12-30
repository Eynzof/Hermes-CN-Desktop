# Hermes 中文社区桌面端文案与本地化规范

本规范适用于所有面向用户的界面文本（React TSX、前端提示/弹窗/Toast、Rust 原生壳错误与托盘/系统通知、`Info.plist`、Windows 安装器）。术语标准以 [`docs/copy/glossary.yaml`](./copy/glossary.yaml) 为唯一真源。

## 1. 面向终端用户，不说研发黑话

- **先结果后动作**：用简短平实的中文直接说明发生了什么、下一步该点哪里。
- **不暴露内部实现**：禁止在主界面出现代码组件名（如 `Composer`）、内部存储/配置文件名（`ui_store`、`update-config.json`）、RPC 方法名或参数名（`rollback.restore`、`skip_history_rewind`）、CDN/灰度机制（`cloudflare-cache`、`灰度授权`、`兼容矩阵`）、研发排期词（`首版`、`V1`、`nightly`）以及内部里程碑编号（`H284`、`P-220`）。
- **克制、不写过度防御长文**：不反复强调「绝不会修改/上传/影响…」「请放心…」「仅存在性检测」。确需说明隐私或边界时控制在半句以内，同一页面不重复贴两次。
- **严禁虚构导航路径**：界面文字引导用户前往某个设置页时，必须复用 `web/src/lib/nav-labels.ts` 中的 `NAV_LABELS` / `NAV_GUIDE`，避免出现不存在的页面名。

## 2. 报错处理：严格分域 + 失败封闭为中文

- **禁止裸显 `err.message`**：路由与组件不得直接把 `error instanceof Error ? error.message : String(error)` 或后端 JSON（`HTTP 500: {"detail":...}`）展示到主提示条、Toast 或系统通知中。
- **严格区分「对话回复失败」与「常规操作失败」**：
  - 对话回复失败走对话报错分类器（可引导前往模型设置、账号订阅、压缩上下文）。
  - 保存设置、增删技能/插件、读写文件、Git 操作等常规接口与 IPC 报错，必须携带调用方操作动词（如「保存配置失败」），严禁套用对话模型商正则。
- **技术原文进折叠详情**：Rust 底层 `reqwest` / `std::io` / `url` / `git` 英文输出统一沉入结构化 `details.raw`；前端仅在可折叠的「查看技术详情」和调试日志里展示原文，系统原生通知永远只显示中文摘要。

## 3. 禁止硬编码英文整句与单平台快捷键

- **无未汉化英文整句**：按钮、标题、表头、空状态、占位符、Tooltip、弹窗正文必须为中文（允许 `glossary.yaml` 中的常见技术专有名词，如 `API Key`、`Base URL`、`Token`、`MCP`、`Git`）。确因展示命令/代码样例需要纯英文时，放在 `<code>` / `<pre>` 内或在该行（或上一行）加 `// copy-allow: <原因>`。
- **跨平台快捷键**：禁止在 UI 文案中写死 `⌘`。统一使用 `web/src/lib/shortcut-keys.ts` 的 `modKey()` / `formatShortcut()` / `formatZoomShortcuts()`，确保 macOS 显示 `⌘`、Windows/Linux 显示 `Ctrl+`。
- **标点与单位**：中文句子使用全角标点（尤其是全角冒号 `：`）；体积统一 `KB / MB / GB`（不用 `KiB / MiB`）；数字与英文单位间留一个半角空格（如 `12.5k Token`、`5 MB`）。

## 4. 本地校验

```bash
pnpm run copy:check        # 静态文案与本地化棘轮（已并入 pnpm typecheck）
```
