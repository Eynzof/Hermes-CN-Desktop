import test from "node:test";
import assert from "node:assert/strict";
import {
  releaseMutationSql,
  releaseSummary,
  resolveUpdaterNotes,
  sqlValue,
  validateReleaseChannel,
} from "./hot-update-control.mjs";
import { selectD1DatabaseIdentifier } from "./d1-database.mjs";

test("D1 name resolves to the UUID required by Wrangler without a config file", () => {
  const uuid = "4742bc7a-340f-4dab-ac72-20336451c059";
  const databases = [{ uuid, name: "hermes-desktop-hot-update-staging" }];
  assert.equal(selectD1DatabaseIdentifier(uuid, databases), uuid);
  assert.equal(
    selectD1DatabaseIdentifier("hermes-desktop-hot-update-staging", databases),
    uuid,
  );
  assert.throws(() => selectD1DatabaseIdentifier("missing", databases), /找不到 D1 database/);
});

test("SQL quoting does not permit string breakout", () => {
  assert.equal(sqlValue("a'b"), "'a''b'");
});

test("promotion is audited and starts from an explicit percent", () => {
  const sql = releaseMutationSql("promote", "desktop-0.8.1-windows-x86_64", 5, {
    actor: "tester",
    workflowUrl: "https://github.com/run/1",
  });
  assert.match(sql, /status = 'published', rollout_percent = 5/);
  assert.match(sql, /INSERT INTO release_events/);
  assert.match(sql, /'tester'/);
});

test("pause and revoke always force rollout to zero", () => {
  assert.match(releaseMutationSql("pause", "release-1"), /rollout_percent = 0/);
  assert.match(releaseMutationSql("revoke", "release-1"), /rollout_percent = 0/);
});

test("invalid percentage is rejected", () => {
  assert.throws(() => releaseMutationSql("set-percent", "release-1", 101), /0–100/);
});

test("D1 registration requires a published release with the matching channel kind", () => {
  assert.doesNotThrow(() =>
    validateReleaseChannel({ isDraft: false, isPrerelease: true }, "canary"),
  );
  assert.doesNotThrow(() =>
    validateReleaseChannel({ isDraft: false, isPrerelease: false }, "stable"),
  );
  assert.throws(
    () => validateReleaseChannel({ isDraft: true, isPrerelease: true }, "prototype"),
    /仍是 draft/,
  );
  assert.throws(
    () => validateReleaseChannel({ isDraft: false, isPrerelease: true }, "stable"),
    /stable/,
  );
  assert.throws(
    () => validateReleaseChannel({ isDraft: false, isPrerelease: false }, "beta"),
    /prerelease/,
  );
});

test("release summary accepts only typed, public status fields", () => {
  const row = {
    status: "published", channel: "stable", version: "1.0.8", rollout_percent: 5,
    authorization: "Bearer hidden", token: "hidden", mirror_url: "https://example.com/?token=hidden",
  };
  assert.deepEqual(releaseSummary(row), {
    status: "published", channel: "stable", version: "1.0.8", rolloutPercent: 5,
  });
  const nightly = "1.0.8-prototype.nightly.20261228.1";
  assert.equal(releaseSummary({ version: nightly }).version, nightly);
  assert.equal(JSON.stringify(releaseSummary({
    status: "Bearer hidden", version: "1.0.8-secret", channel: "private", rollout_percent: ["hidden"],
  })), "{}");
});

test("resolveUpdaterNotes rejects placeholder notes on stable and extracts concise updater copy", () => {
  assert.throws(
    () =>
      resolveUpdaterNotes(
        { body: "固定 Desktop/Core/Runtime 输入构建。Windows 系统签名模式：none；所有更新包采用 Tauri 签名。" },
        { tag: "v1.0.8", channel: "stable" },
      ),
    /占位文案/,
  );
  const richBody = `# Hermes Agent 中文社区桌面版 v1.0.8

## 核心亮点

- 全新全幅三栏桌面壳与 120Hz 流畅度优化，切换会话不再卡顿。
- 新增内置产物库与企微、QQ 机器人图形化接入引导。

## 安装包与平台说明

| 平台 | 文件 |
| --- | --- |
| Windows | setup.exe |

<details>
<summary>构建溯源与校验信息</summary>
- Desktop 源码提交：abc
</details>
`;
  const notes = resolveUpdaterNotes({ body: richBody }, { tag: "v1.0.8", channel: "stable" });
  assert.match(notes, /全新全幅三栏桌面壳/);
  assert.doesNotMatch(notes, /setup\.exe/);
  assert.doesNotMatch(notes, /构建溯源与校验信息/);
});
