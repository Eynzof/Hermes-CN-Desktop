# 真机测试（qa/real-device）

固定用例库，按级别跑在真机上：mac（一台真机为主，控制端所在的虚拟机补充）和 Windows，对话类用例走真实模型 Strata。用例表见 [CASES.zh.md](CASES.zh.md)；判定规则、报告格式以测试组的 SOP 为准。这里只说怎么跑、怎么改。

只用标准库：控制端和 mac 执行端用系统自带的 `/usr/bin/python3`（≥ 3.9），Windows 执行端用 Python 3 和 PowerShell 5.1。不装 npm 或 pip 依赖。

## 站点配置

机器地址、ssh 别名、包目录这些不进仓库，放在 `~/.config/hermes-qa/rdqa-site.json`（或环境变量 `RDQA_SITE` 指的文件），字段见 `site.example.json`：

- `host`：中转机的 ssh 别名。包、Strata 网关、git、证据归档都在这台上。
- `host_qa_dir` / `local_qa_dir`：测试包根目录，分别是中转机上（相对 `$HOME`）和控制端挂载看到的路径。
- `host_desktop_repo`：中转机上 Desktop 仓库的位置（相对 `$HOME`），用来按 desktopSha 构建界面、读 release workflow。
- `mb.ssh`、`win.ssh`、`win.ssh_opts`：从中转机再跳到 mac 真机和 Windows 的 ssh 目标。
- `min_idle_s`（mb、win）：最近这么多秒内有键鼠输入，或开着不属于本轮的 Hermes，就不开跑（退出码 3）。
- `screenshots`（mac 执行端，可选，默认关）：用例失败时（以及用例自己调用 `t.shot()` 时）只截这一轮 App 自己的窗口（`screencapture -l <窗口号>`），不截全屏，存进证据目录。只在那台机器给控制端授了“录屏”权限、且不是别人日常用的机器时打开；MacBook 不开。
- `iso_exclude`（各执行端，可选）：这台机器上别人或别的会话的工作目录（`~/...`），ISO-03 查“写到便携目录以外”时跳过它们，并在结果里写明跳过了哪些。只放和本轮无关的目录，不能放 App 自己会写的路径。
- ISO-04（mac）比对真实用户目录里这个 bundle id 的条目。mac 执行端每 10 秒记一次不属于本测试的同一 App 进程（比如共用虚拟机上别的会话在跑同一 bundle id 的本地构建）；真实目录变了而期间有这种进程时，ISO-04 记 SKIP 并写明是谁，不判失败。比对的基线是执行端第一次 prepare 时拍的，每轮都重拍。
- mac 执行端屏幕锁定时（`ioreg` 的 `CGSSessionScreenIsLocked`）不开跑，退出码 2：锁屏或屏幕熄灭时 WKWebView 被挂起，驱动页面的用例全会超时。夜里在别人的 Mac 上跑，要那台机器保持解锁、屏幕常亮。机器锁着时加 `--when-locked no-page`（或站点配置 `when_locked: no-page`）：只跑不驱动页面的用例——pkg 阶段（哈希、签名公证、更新通道）和标了 `no_page` 的 LIFE-01、ISO-01、ISO-04、MAC-01（App 照常启动退出，只等内核就绪），其余记 SKIP 并写明“锁屏，WKWebView 被挂起”；mac 的页面用例以 A7 为准。`--no-page` 不管屏幕锁没锁都这样跑（MacBook 只做不驱动页面的检查时用），SKIP 原因写成 no-page。
- `guard_focus`（a7、mb）：App 启动抢到前台后是否把焦点还回去。mac 上窗口被完全遮住时 WKWebView 会被挂起，页面驱动随之停住，所以无人值守的轮次要设成 `false`，让 App 留在前台；屏幕熄灭或锁屏时也一样会挂起。

Strata 网关在中转机上启动，`--upstream`、`--model`、`--key-file` 都要显式给，key 只在中转机上。

## 跑

在控制端（mac）上：

```bash
python3 qa/real-device/rdqa.py run --pkg 1.0.0-qa.3 --tier P0 --target a7
python3 qa/real-device/rdqa.py run --pkg 1.0.0-qa.4 --tier P0 --target all --against <上一轮 run-id>
python3 qa/real-device/rdqa.py run --pkg 1.0.0-qa.4 --tier P0 --cases 'GW-*,CRON-02' --only --target win
python3 qa/real-device/rdqa.py report <run-id> --against <run-id>
python3 qa/real-device/rdqa.py report <a7-run>,<win-run>,<mb-run> --against <上一包的同样几轮> --name std-<版本> --publish
python3 qa/real-device/rdqa.py doctor
python3 qa/real-device/rdqa.py prune --dry-run
python3 qa/real-device/rdqa.py cases --markdown
```

- `--pkg`：版本号（在测试包根目录下找 `<版本>/`，核对 `SHA256SUMS`）或目录。
- `--target`：`a7`（控制端本机）、`mb`（mac 真机）、`win`，逗号分隔；`all` = `mb,win`，两台并行。
- `--cases`：在 `--tier` 选出的用例之外追加这些编号（支持 `*`，可以跨级别）；加 `--only` 则只跑这些编号，用于调试和复测，不能当准入结论。
- `--from`：升级用例的起点版本，默认 `expect/1.0.json` 的 `prev_release`。
- 包目录可以一个平台一个平台地到（先有 `release-win32-x64/`，mac 的后到）；`SHA256SUMS` 之外也读 `SHA256SUMS.<平台>` 这类分平台的校验文件。
- `--mac-arch x64`：测 mac 的 x64 包（`release-darwin-x64/`），在 Apple 芯片上靠 Rosetta 运行，机器上要装了 Rosetta。结果记在 `a7-x64`、`mb-x64` 这样的单独一列，和同一台机器的 arm64 基线比。
- `--variant <名> --variant-label <标签>`：这一轮 mac 的结果记成单独一列（`a7-<名>`），例如本地构建、不是 CI 包的提前验证。`--skip-cases <编号,...> --skip-reason <原因>`：这些用例不跑，记 SKIP 并写明原因（例如本地构建的签名、公证检查）。
- `report` 给多个 run-id（逗号分隔）时合并成一份报告，存到 `runs/<--name>/`：每台机器各跑一轮、或复测了个别用例，都可以这样出一份总报告；同一用例、同一执行端以后面的 run 为准（后面那轮只是 SKIP 或 NOTRUN 时保留前面的实际结果），报告开头列出合并自哪几轮。和基线比时先找同一执行端，基线没有这台机器就和同平台的比（mb 对 a7）。`--publish` 另抄一份到共享笔记目录。`--relabel-known` 按当前的 `known-issues.json` 把 FAIL 改记为 KNOWN（用于登记之前跑的轮次；报告开头写明改了哪几条）。`--notrun-reason <执行端>=<原因>` 给这台机器的 NOTRUN 写上原因（原始错误保留在括号里），`--label <执行端>=<标签>` 改这份报告里一列的平台名，`--notes <文件>` 把一段 markdown 放进报告开头的“说明”一节。
- 退出码：0 全部 PASS/KNOWN；1 有 FAIL 或 NOTRUN；2 环境问题（网关或 Strata 不通、执行端起不来），没开始测；3 机器有人在用（最近 `min_idle_s` 秒内有键鼠输入，或开着不属于本轮的 Hermes），没开始测，稍后再跑。

- 正常退出 App（`App.stop()`）前，先等 App 日志 `logs/app.log` 里这次启动的 “ready”（最多 30 秒）：内核接口和页面会先于 App 登记“自己的内核”应答，这段时间里退出会把内核留下（F-09，LIFE-06 专门复现）。要故意在启动中退出的用例传 `wait_boot=False`。

在别人日常用的机器上弹窗口的轮次，先按 SOP 2.3 告知机器主人。

## 结构

| 路径 | 作用 |
|---|---|
| `rdqa.py` | 入口 |
| `cases/*.py` | 用例。每条一个函数，`@case(编号, 级别, 标题, plat=, phase=, order=, timeout=, regress=)` |
| `cases/_h.py` | 用例共用：拉起 App、经页面聊天、轮询状态、退出后查残留 |
| `expect/1.0.json` | 版本线期望值（平台数、预装插件数、时限、内核版本）。改期望只改这里 |
| `known-issues.json` | 已知问题：用例、平台、问题链接、`until`（预计修复的 Desktop 版本）或 `runtime_through`（内核问题：内置内核是这个版本或更早时算已知，换了新内核就失效）、批准人。到期自动变 FAIL |
| `lib/core.py` | 用例注册、`T`（用例拿到的上下文）、单条用例的执行和重试规则 |
| `lib/runner.py` | 每个执行端一个线程，按 phase/order 顺序跑；mac 真机上每条用例后查真实目录，有变化就中止 |
| `lib/site.py`、`site.example.json` | 站点配置（仓库外的 JSON） |
| `lib/runctx.py` | 一轮的状态；`AppCtl` 管 App 的启动、退出、box 切换 |
| `lib/execs.py` | 三种执行端：怎么部署、怎么连到 agent |
| `lib/transport.py` | 控制端和 agent 之间的 JSON 行协议 |
| `lib/wsrpc.py` | 内核 `/api/ws` JSON-RPC 客户端（标准库实现），升级用例在上一版上造数据用 |
| `lib/report.py` | `results.json`、`report.zh.md`，和基线对比 |
| `lib/pkgs.py` | 找包、核对哈希、读 release-fragment、在中转机构建同一 commit 的界面 |
| `agentcore.py` | agent 的平台无关部分：页面驱动、内核 API、限定在运行目录里的文件操作 |
| `mac/agent.py`、`mac/macapp.py` | mac 执行端：隔离环境、`open -g` 启动并把焦点还回去、退出、只认本轮进程 |
| `win/agent.py`、`win/winlib.py` | Windows 执行端：交互式计划任务里运行，作业对象，托盘菜单退出，控制台窗口监视 |
| `win/relay.py`、`win/task.ps1` | ssh 会话里的转发；注册和删除计划任务 |
| `driver/inject.py`、`driver/page_server.py` | 把同一 desktopSha 构建的界面装进运行目录的 `ui/versions/9.9.9-qa`，注入驱动脚本 |
| `driver/ui.js` | 页面操作库，所有选择器集中在开头的 `SEL` |
| `gate/strata_gate.py` | 中转机上的 Strata 网关：唯一持有 key，限并发，记参数摘要和流式增量数，故障注入 |
| `gate/scan_evidence.py` | 在中转机上扫证据目录，确认没有 key 或 key 的片段 |

## 隔离

每轮一个运行目录（mac `~/<mac_base>/<run-id>/<执行端>/`，Windows `<win_base>\<run-id>\`），下分 box：`main`（主流程）、`upg`（升级）。HOME、CFFIXED_USER_HOME（mac 上 WebKit 存储靠它隔离）、TMPDIR、USERPROFILE/LOCALAPPDATA/APPDATA（Windows）、HERMES_DESKTOP_RUNTIME_ROOT、HERMES_GATEWAY_LOCK_DIR 都指进 box。只杀本轮的进程（按运行目录和进程树，Windows 另核对创建时间）。Windows 上每条用例前后各查一次名为 `Hermes_Gateway*` 的计划任务：0.9.x 内核的 `gateway start` 没有控制台可问时会默认装这个登录自启任务，它是唯一会跑出重定向目录的东西。跑上一版时给它设 `HERMES_GATEWAY_INSTALL_START_ON_LOGIN=0` 防止装上；用例期间新出现、且运行的命令在本测试目录下的，测试删掉并写进结果（升级用例记为观察，其余用例判 FAIL）；机器上已有不属于本测试的同名任务时，升级用例直接 SKIP，不去碰它。Strata 只经 127.0.0.1 上的网关访问，key 不离开中转机。

- 旧运行目录：每轮结束时，mac 执行端上更早的运行目录删掉解开的 App 副本（box 下的 `app/`）和内核副本（`rt/versions/`），这两样能从测试包重新解开；`logs/`、`rt/hermes-home/`、`rt/downloads/`、`app-prev/` 和控制端的证据 `runs/` 都留着。最近几轮保持完整，按日志最后写入的时间算：站点配置 `keep_runs`，A7 默认 2 轮，MacBook 默认 1 轮，本轮也算在里面。有进程从那个目录运行、或日志 30 分钟内还有写入的轮次不动。报告的“环境卫生”一节写明删了几轮、释放多少、还剩多少。`--no-prune` 跳过这一步。`rdqa.py prune [--keep N] [--dry-run]` 在 A7 上手动做同样的事。Windows 执行端不做这一步。`rdqa.py clean <run-id>` 仍会删掉那一轮的整个运行目录，日志也一起删。

## 加用例

1. 在 `cases/` 对应文件里加一个函数，编号按 SOP 3.1 分配，不复用。
2. 断言只看标记、工具调用、接口和磁盘状态，不看措辞。模型没照做用 `t.flake()`（新会话重试一次，记 FLAKE-M）；产品问题用 `t.check()`，不重试。
3. 选择器加在 `driver/ui.js` 的 `SEL`，优先 `aria-label`、`data-*`。
4. 期望值放 `expect/`。
5. 重新生成用例表：`python3 qa/real-device/rdqa.py cases --markdown`，写进 `CASES.zh.md`。
