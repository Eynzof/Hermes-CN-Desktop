import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildProvenanceSection,
  classifyCommits,
  extractUpdaterNotes,
  generateDraftMarkdown,
  isPlaceholderReleaseNotes,
  renderReleaseNotes,
  validateReleaseNotesBody,
} from "./release-notes.mjs";

const VALID_STABLE_NOTES = `# Hermes Agent 中文社区桌面版 v1.0.8

> **内置社区内核**：\`runtime-v1.0.3-cn.16\`
> **发布日期**：2026-12-29
> **支持平台**：Windows x64、macOS 14+

## 核心亮点

- **全新三栏桌面壳与 120Hz 流畅度**：重构全幅三栏工作台、双竖栏导航与 5 大标签页高级设置，支持会话瞬切与平滑流式渲染。
- **内置产物库与企微 / QQ 接入**：支持一键发布行内产物卡片、多格式预览与 PDF 导出，新增企业微信与 QQ 机器人图形化接入。

## 修复与优化

- 修复多档案隔离与后台网关优雅退出，提升长对话与大仓库场景稳定性。
- 新增 CNB 国内公开 Release 自动同步加速链路。

## 安装包与平台说明

| 平台 | 文件名 |
| --- | --- |
| Windows | \`Hermes_Agent_CN_Desktop_1.0.8_x64-setup.exe\` |

## 升级指南

1. 应用内一键升级或退出托盘后覆盖安装。

## 许可与社区支持

- 个人及非商业免费。
`;

test("isPlaceholderReleaseNotes catches old CI boilerplate, CNB placeholder, and unfilled template markers", () => {
  assert.ok(isPlaceholderReleaseNotes(""));
  assert.ok(
    isPlaceholderReleaseNotes(
      "固定 Desktop/Core/Runtime 输入构建。Windows 系统签名模式：none；所有更新包采用 Tauri 签名。",
    ),
  );
  assert.ok(isPlaceholderReleaseNotes("Mirrored signed release v1.0.8."));
  assert.ok(isPlaceholderReleaseNotes("## 核心亮点\n- TODO 补全说明"));
  assert.ok(isPlaceholderReleaseNotes("# Hermes Agent 中文社区桌面版 vX.Y.Z\n- 待补充"));
  assert.equal(isPlaceholderReleaseNotes(VALID_STABLE_NOTES), null);
});

test("validateReleaseNotesBody enforces version, structure, and length for stable releases", () => {
  assert.equal(validateReleaseNotesBody(VALID_STABLE_NOTES, { tag: "v1.0.8", channel: "stable" }).ok, true);
  assert.throws(
    () => validateReleaseNotesBody("固定 Desktop/Core/Runtime 输入构建。", { tag: "v1.0.8", channel: "stable" }),
    /占位文案/,
  );
  assert.throws(
    () => validateReleaseNotesBody("# v1.0.8\n## 核心亮点\n- 短", { tag: "v1.0.8", channel: "stable" }),
    /过于简短/,
  );
  assert.throws(
    () => validateReleaseNotesBody(VALID_STABLE_NOTES.replaceAll("1.0.8", "1.0.7"), { tag: "v1.0.8", channel: "stable" }),
    /版本号 1\.0\.8/,
  );
  assert.equal(
    validateReleaseNotesBody("# v1.0.9-rc.1\n\n- 预发布测试构建，用于验证内核连接与升级流程。", {
      tag: "v1.0.9-rc.1",
      channel: "canary",
    }).ok,
    true,
  );
});

test("renderReleaseNotes fails closed on missing stable file, appends provenance, and auto-generates prerelease notes", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-release-notes-"));
  try {
    assert.throws(
      () => renderReleaseNotes({ tag: "v1.0.8", channel: "stable", repoRoot: root }),
      /缺少发布说明文件/,
    );

    const notesDir = path.join(root, "docs", "release", "notes");
    mkdirSync(notesDir, { recursive: true });
    writeFileSync(path.join(notesDir, "v1.0.8.md"), VALID_STABLE_NOTES, "utf8");

    const rendered = renderReleaseNotes({
      tag: "v1.0.8",
      channel: "stable",
      repoRoot: root,
      record: {
        desktopSha: "624587cad812fd34e17247f1a0852b7299b545fd",
        coreSha: "b51c7ad000000000000000000000000000000000",
        bundledRuntimeTag: "runtime-v1.0.3-cn.16",
        releasePolicy: { windowsSigning: "none" },
      },
    });
    assert.match(rendered.markdown, /## 核心亮点/);
    assert.match(rendered.markdown, /<details>\n<summary>构建溯源与校验信息<\/summary>/);
    assert.match(rendered.markdown, /624587cad812fd34e17247f1a0852b7299b545fd/);
    assert.match(rendered.markdown, /runtime-v1\.0\.3-cn\.16/);

    const prerelease = renderReleaseNotes({
      tag: "v1.0.9-rc.1",
      channel: "canary",
      repoRoot: root,
      runtimeTag: "runtime-v1.0.3-cn.17",
      windowsSigning: "none",
    });
    assert.equal(prerelease.source, "auto-generated");
    assert.match(prerelease.markdown, /v1\.0\.9-rc\.1/);
    assert.match(prerelease.markdown, /构建溯源与校验信息/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extractUpdaterNotes strips tables, install/license footers, and provenance details for the in-app dialog", () => {
  const withProvenance = `${VALID_STABLE_NOTES}${buildProvenanceSection({
    tag: "v1.0.8",
    desktopSha: "624587ca",
    bundledRuntimeTag: "runtime-v1.0.3-cn.16",
    windowsSigning: "none",
  })}`;
  const summary = extractUpdaterNotes(withProvenance, { tag: "v1.0.8" });
  assert.match(summary, /全新三栏桌面壳/);
  assert.match(summary, /修复多档案隔离/);
  assert.doesNotMatch(summary, /构建溯源与校验信息/);
  assert.doesNotMatch(summary, /安装包与平台说明/);
  assert.doesNotMatch(summary, /许可与社区支持/);
  assert.doesNotMatch(summary, /x64-setup\.exe/);
  assert.doesNotMatch(summary, /^# Hermes Agent/m);

  const truncated = extractUpdaterNotes(withProvenance, { tag: "v1.0.8", maxLength: 260 });
  assert.ok(truncated.length <= 265);
  assert.match(truncated, /完整更新日志：https:\/\/github\.com\/Eynzof\/Hermes-CN-Desktop\/releases\/tag\/v1\.0\.8/);
});

test("classifyCommits and generateDraftMarkdown group user-facing changes and filter internal CI chores", () => {
  const commits = [
    { sha: "1111111", subject: "feat(chat): add smooth streaming reveal" },
    { sha: "2222222", subject: "perf(scroll): unlock 120Hz scrolling" },
    { sha: "3333333", subject: "fix(archive): isolate archive writes per profile" },
    { sha: "4444444", subject: "ci: speed up rust-test workflow" },
  ];
  const groups = classifyCommits(commits);
  assert.equal(groups.features.length, 1);
  assert.equal(groups.improvements.length, 1);
  assert.equal(groups.fixes.length, 1);
  assert.equal(groups.internal.length, 1);

  const draft = generateDraftMarkdown({
    tag: "v1.0.9",
    fromTag: "v1.0.8",
    runtimeTag: "runtime-v1.0.3-cn.17",
    date: "2026-12-30",
    commits,
  });
  assert.match(draft, /add smooth streaming reveal/);
  assert.match(draft, /unlock 120Hz scrolling/);
  assert.match(draft, /isolate archive writes per profile/);
  assert.doesNotMatch(draft, /speed up rust-test workflow/);
  assert.match(draft, /runtime-v1\.0\.3-cn\.17/);
});
