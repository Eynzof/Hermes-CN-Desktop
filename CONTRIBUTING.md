# Contributing

感谢你愿意参与 Hermes Agent CN Desktop。这个项目仍处于 alpha 阶段，欢迎通过 Issue、Discussion 和 Pull Request 参与设计、修复和验证。

## 分支模型

- `main` 是唯一长期主干，应该始终保持可构建、可测试。
- 所有变更请从 `main` 拉短生命周期分支，例如 `feature/...`、`fix/...`、`docs/...`。
- PR 合并后请删除临时分支。
- 维护旧版本补丁时才创建 `release/vX.Y` 分支。

## 提交规范

提交信息使用 Conventional Commits：

```text
feat: add runtime diagnostics panel
fix: refresh stale session token
style: tune sidebar spacing
chore: update release workflow
```

标题请使用英文短句、命令式语气。正文可以中英混用，但应解释“为什么做这个变更”。

## 本地验证

提交 PR 前建议运行：

```bash
pnpm typecheck
pnpm test:unit
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test --all-features --no-fail-fast
```

如果你的变更涉及打包、runtime staging 或平台特定逻辑，请在 PR 中说明测试平台和手动验证步骤。

## Pull Request 要求

PR 描述应包含：

- 变更目的和背景。
- 主要实现点。
- 测试命令或手动验证步骤。
- 对用户可见行为、配置、数据迁移或发布流程的影响。

请避免把本地生成物、私有配置、日志、token、密钥、`.env`、打包产物和大体积依赖提交到仓库。

## 贡献的版权归属与授权

本项目的著作权人是青岛万德缦思网络科技有限公司（下称“项目方”）。社区版以 PolyForm Noncommercial 1.0.0 发布，项目方同时对外提供商业授权，详见 [LICENSE](./LICENSE)。为了让这两种授权方式都能覆盖社区贡献，自 2026 年 12 月 23 日起，你向本仓库提交贡献即表示同意以下条件。贡献包括 Pull Request、补丁，以及在 Issue、Discussion 中贴出的代码、文档、设计和翻译。

1. **权利归属**：你将该贡献的著作财产权转让给项目方。署名权等人身权利仍归你，你的名字保留在提交记录里。
2. **兜底授权**：上述转让在法律上未能生效或不能转让的部分，你授予项目方一项全球范围、永久、不可撤销、免费、可再许可的许可，项目方可以复制、修改、发行该贡献，并以任何许可证（包括商业许可）对外授权。
3. **你的保证**：贡献是你本人原创，或者你有权按上述条件提交。贡献属于职务作品或包含第三方代码的，你已取得雇主或权利人的许可，并在 PR 中注明来源和许可证。
4. **你仍可自用**：项目方许可你在自己的项目中继续使用、修改和发布你本人提交的贡献。

不同意以上条件的，请不要提交贡献。有疑问请联系 lijiale@wanderminds.cn。
