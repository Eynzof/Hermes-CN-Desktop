# MacStudio 一次性隔离 macOS ARM64 编译 VM 方案

## 1. 背景与定位

GitHub Actions 免费托管的 `macos-15`（ARM64）节点经常在排队 15–30 分钟后因容量不足直接被取消（`The job was not acquired by Runner of type hosted even after multiple attempts`）。

利用本地 Apple Silicon 宿主机（MacStudio，18 核 / 128 GB 内存 / 1.1 TB 可用 NVMe）运行 **一次性隔离 macOS 15 ARM64 虚拟机** 承接 `hermes-release-arm64` 构建任务，可将 ARM64 排队时间降到接近 0，且彻底避免宿主机钥匙串、1Password 与工作区被 CI 任务触及。

## 2. 安全红线（强制）

1. **禁止将自托管 runner 直接注册到公开仓库**（`Eynzof/Hermes-CN-Desktop` / `Eynzof/Hermes-CN-Core` 均为公开仓库）。
2. 仅允许将 runner 注册到以下二者之一：
   - **私有发布编排仓库**（如 `Eynzof/hermes-cn-release-orchestrator`，`private=true`，由维护者通过 `workflow_dispatch` 触发，拉取固定 commit SHA 执行构建与签名）；
   - **CNB 私有构建组织**（与公网下载分发组织物理隔离）。
3. **单任务销毁（`--ephemeral`）**：每个构建任务从只读基准镜像 `hermes-ci-base` APFS CoW 秒级克隆，执行完 1 个 job 后立即 `tart stop && tart delete` 销毁整台 VM。
4. **Apple 虚拟化并发上限**：Apple Virtualization.framework 单台 Mac 宿主机最多同时运行 **2 台 macOS VM**。当前 MacStudio 上常驻 1 台 macOS VM（`Claude-A5`；`Claude-A12` 为 `win-11`，`Claude-Gateway` 为 `debian`），因此正好剩余 **1 个完整 macOS VM 槽位** 给构建 VM，互不冲突。

## 3. 一次性准备基准镜像（`hermes-ci-base`）

```bash
# 1. 安装 Tart（Apple Virtualization.framework 轻量虚拟机）
brew install cirruslabs/cli/tart

# 2. 拉取 macOS 15 + Xcode CLT 基础镜像（或克隆已有干净 macOS 15 镜像）
tart clone ghcr.io/cirruslabs/macos-sequoia-xcode:latest hermes-ci-base
tart set hermes-ci-base --cpu 8 --memory 24576

# 3. 临时启动并安装固定工具链（只需执行一次）
tart run hermes-ci-base --no-graphics &
VM_IP="$(tart ip hermes-ci-base)"
ssh admin@"$VM_IP" '
  set -euo pipefail
  # Rust stable + Node 22 + pnpm 9.15 + uv + Python 3.13 + gh + create-dmg
  brew install node@22 pnpm uv python@3.13 gh
  curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
  # 预装 GitHub Actions Runner（不注册，留给每次克隆后 --ephemeral 临时注册）
  mkdir -p ~/actions-runner && cd ~/actions-runner
  curl -fsSL -o actions-runner.tar.gz \
    https://github.com/actions/runner/releases/download/v2.323.0/actions-runner-osx-arm64-2.323.0.tar.gz
  tar xzf actions-runner.tar.gz && rm -f actions-runner.tar.gz
'
# 配置免密 SSH 公钥后关机定版基准镜像
tart stop hermes-ci-base
```

## 4. 启动单次隔离编译任务

使用仓库自带脚本 `scripts/ci/macos-arm64-ephemeral-vm.sh`（内置公开仓库拦截校验、stdin 传递短生命周期注册 token、退出强制清理）：

```bash
RUNNER_REPO="Eynzof/hermes-cn-release-orchestrator" \
RUNNER_LABELS="self-hosted,macOS,ARM64,hermes-release-arm64" \
VM_SSH_KEY="$HOME/.ssh/id_ed25519_vm_macos" \
bash scripts/ci/macos-arm64-ephemeral-vm.sh hermes-ci-base
```

如需在 CNB 私有构建组织下运行，将 VM 内的启动命令替换为 `orange-runner` 单次执行模式并指向私有构建组织即可，同样保持每任务销毁。
