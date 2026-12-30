# Hermes Agent 中文社区桌面版 vX.Y.Z

> **内置社区内核**：`runtime-vX.Y.Z-cn.N`
> **发布日期**：YYYY-MM-DD
> **支持平台**：Windows x64（Windows 10 / 11）、macOS 14+（Apple Silicon M 系列 / Intel x64）
> **官网与国内高速下载**：[https://desktop.hermesagent.org.cn](https://desktop.hermesagent.org.cn) · [CNB 国内发布镜像](https://cnb.cool/hermesagent-cn/Hermes-CN-Desktop/-/releases)

一句话概述本版本最值得关注的变化。

---

## 核心亮点

### 1. 模块或能力名称
- **要点标题**：面向用户的变化说明，讲清楚解决了什么问题或新增了什么能力。

---

## 修复与优化

- **分类名称**：简明描述重要问题修复与性能/体验优化。

---

## 安装包与平台说明

本版本安装包均已内置对应社区内核，开箱即用：

| 平台 | 架构 / 系统要求 | 安装版 | 免安装版（Portable） | 签名说明 |
| --- | --- | --- | --- | --- |
| **Windows** | x64 · Windows 10 / 11 | `Hermes_Agent_CN_Desktop_X.Y.Z_x64-setup.exe` | `Hermes.Agent.CN.Desktop_X.Y.Z_x64-windows-portable.zip` | 暂未购买商业 Authenticode 证书，如遇 SmartScreen 提示请选择「更多信息 → 仍要运行」；应用内更新采用项目 Ed25519 正式签名校验 |
| **macOS（Apple Silicon）** | arm64（M 系列）· macOS 14+ | `Hermes_Agent_CN_Desktop_X.Y.Z_aarch64.dmg` | `Hermes.Agent.CN.Desktop_X.Y.Z_aarch64-macos-portable.zip` | 已通过 Apple Developer ID 签名与官方公证 |
| **macOS（Intel）** | x64 · macOS 14+ | `Hermes_Agent_CN_Desktop_X.Y.Z_x64.dmg` | `Hermes.Agent.CN.Desktop_X.Y.Z_x64-macos-portable.zip` | 已通过 Apple Developer ID 签名与官方公证 |

---

## 升级指南

1. **应用内升级（推荐）**：打开「**设置 / 高级 → 软件更新**」，检查更新并下载安装；升级前会自动优雅关停后台网关，所有会话、配置、档案、记忆与技能完整保留。
2. **安装包覆盖升级**：先从系统托盘完全退出正在运行的 Hermes Agent CN Desktop，直接运行新版安装器或拖入「应用程序」覆盖即可，无需卸载、无需删除数据目录；免安装版（Portable）覆盖程序文件时请保留同级 `data` 目录。

---

## 许可与社区支持

- **开源与许可**：本项目源码公开，个人及非商业使用遵循 [PolyForm Noncommercial License 1.0.0](./LICENSE) 免费；企业及商业使用授权请访问 [企业服务页](https://hermesagent.org.cn/enterprise) 或联系 `lijiale@wanderminds.cn`。
- **中文社区与交流**：[官网主站](https://hermesagent.org.cn) · [中文文档](https://hermesagent.org.cn/docs) · [加入社区社群](https://hermesagent.org.cn/groups)
