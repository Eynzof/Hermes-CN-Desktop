import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  extractRegisteredFeatures,
  runFeatureCheck,
  scanFeatureUsages,
} from "./check-features.mjs";

function makeTempProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-features-check-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

test("real repository passes feature registry check with wired H251 switches", () => {
  const result = runFeatureCheck(process.cwd());
  assert.deepEqual(result.faults, []);
  assert.ok(result.registered.includes("sidebarHoverFreeze"));
  assert.ok(result.registered.includes("sidebarEdgePeek"));
  assert.ok((result.usedByFeature.get("sidebarHoverFreeze")?.length ?? 0) >= 1);
  assert.ok((result.usedByFeature.get("sidebarEdgePeek")?.length ?? 0) >= 1);
});

test("rejects unregistered / graduated feature IDs in useFeatureEnabled and featureEnabled", () => {
  const dir = makeTempProject({
    "web/src/lib/features.ts": `
      export const FEATURES = {
        liveSwitch: {
          stage: "experimental",
          defaultOn: true,
          title: "活跃开关",
          description: "真实接线开关",
          revertNote: "关闭即恢复",
        },
      } as const;
    `,
    "web/src/components/sample.tsx": `
      const a = useFeatureEnabled("liveSwitch");
      const b = useFeatureEnabled("graduatedFlag");
      const c = featureEnabled('droppedFlag');
    `,
  });

  try {
    const result = runFeatureCheck(dir);
    assert.equal(result.faults.length, 2);
    assert.match(result.faults[0], /sample\.tsx:3: useFeatureEnabled\("graduatedFlag"\)/);
    assert.match(result.faults[1], /sample\.tsx:4: featureEnabled\("droppedFlag"\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects dead registered no-op switches and missing experimental copy", () => {
  const dir = makeTempProject({
    "web/src/lib/features.ts": `
      export const FEATURES = {
        deadSwitch: {
          stage: "experimental",
          title: "未接线开关",
          description: "没有消费方",
          revertNote: "",
        },
      } as const;
    `,
    "web/src/components/sample.tsx": `export const x = 1;`,
  });

  try {
    const result = runFeatureCheck(dir);
    assert.equal(result.faults.length, 2);
    assert.match(result.faults[0], /missing revertNote/);
    assert.match(result.faults[1], /never read via useFeatureEnabled\/featureEnabled/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ignores test files and comments when scanning usages", () => {
  const dir = makeTempProject({
    "web/src/lib/features.ts": `
      export const FEATURES = {
        alpha: {
          stage: "beta",
          title: "Alpha",
          description: "Beta feature",
          revertNote: "关闭即恢复",
        },
      } as const;
    `,
    "web/src/components/consumer.tsx": `
      // useFeatureEnabled("commentedOutFlag")
      export const active = featureEnabled("alpha");
    `,
    "web/src/components/consumer.test.tsx": `
      useFeatureEnabled("testOnlyFakeFlag");
    `,
  });

  try {
    const result = runFeatureCheck(dir);
    assert.deepEqual(result.faults, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("extractRegisteredFeatures and scanFeatureUsages handle quotes and metadata", () => {
  const map = extractRegisteredFeatures(`
    export const FEATURES = {
      "quoted-id": {
        stage: 'experimental',
        betaOnly: true,
        defaultOn: false,
        title: "引号键",
        description: "说明",
        revertNote: "关闭后恢复",
      },
    } as const;
  `);
  assert.equal(map.get("quoted-id")?.betaOnly, true);
  assert.equal(map.get("quoted-id")?.defaultOn, false);

  const usages = scanFeatureUsages(`const x = useFeatureEnabled('quoted-id');`, "a.tsx");
  assert.deepEqual(usages, [
    { file: "a.tsx", line: 1, fnName: "useFeatureEnabled", id: "quoted-id", dynamic: false },
  ]);
});

test("P1-6 AST scanner handles URLs/escaped quotes in registry, ignores strings & property calls, and rejects dynamic/template calls", () => {
  const dir = makeTempProject({
    "web/src/lib/features.ts": `
      export const FEATURES = {
        liveSwitch: {
          stage: "experimental",
          defaultOn: true,
          title: "带 \\"引号\\" 与 https://example.com 的开关",
          description: "包含 /* 不是注释 */ 和 '单引号' 说明",
          revertNote: "关闭后立即恢复 // 原样保留",
        },
      } as const;
    `,
    "web/src/components/safe.tsx": `
      const example = "useFeatureEnabled('fakeInString')";
      const tmpl = \`featureEnabled("fakeInTemplate")\`;
      const methodCall = obj.featureEnabled("ignoredMethod");
      export const ok = useFeatureEnabled("liveSwitch");
    `,
    "web/src/components/bad-dynamic.tsx": `
      const key = "liveSwitch";
      export const a = useFeatureEnabled(key);
      export const b = featureEnabled(\`liveSwitch\`);
    `,
  });

  try {
    const result = runFeatureCheck(dir);
    assert.equal(result.faults.length, 2);
    assert.match(result.faults[0], /bad-dynamic\.tsx:3: useFeatureEnabled\(key\) must pass a static string literal/);
    assert.match(result.faults[1], /bad-dynamic\.tsx:4: featureEnabled\(`liveSwitch`\) must pass a static string literal/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
