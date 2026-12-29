import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  checkBundle,
  contentHash,
  DEFAULT_CURATED_DIR,
  gitBlobSha,
  readSources,
  syncLocalBundle,
  validRel,
  vendorBundle,
} from "./vendor-curated-skills.mjs";

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

function makeFakeGitHub(repoFilesByKey) {
  return async (url, { json = false } = {}) => {
    const treeMatch = url.match(
      /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/git\/trees\/([0-9a-f]{40})\?recursive=1$/,
    );
    if (treeMatch) {
      const key = `${treeMatch[1]}@${treeMatch[2]}`;
      const files = repoFilesByKey[key];
      if (!files) throw new Error(`unexpected tree request: ${key}`);
      const tree = Object.entries(files).map(([path, content]) => {
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
        return { type: "blob", path, size: buf.length, sha: gitBlobSha(buf) };
      });
      return json ? { truncated: false, tree } : Buffer.from(JSON.stringify({ truncated: false, tree }));
    }

    const rawMatch = url.match(
      /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/([0-9a-f]{40})\/(.+)$/,
    );
    if (rawMatch) {
      const key = `${rawMatch[1]}@${rawMatch[2]}`;
      const rel = rawMatch[3].split("/").map(decodeURIComponent).join("/");
      const files = repoFilesByKey[key];
      if (!files || !(rel in files)) throw new Error(`unexpected raw request: ${key}/${rel}`);
      const content = files[rel];
      return Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    }

    throw new Error(`unexpected url: ${url}`);
  };
}

test("repository curated-skills passes offline check with expected 26 compliant skills", () => {
  const problems = checkBundle({ curatedDir: DEFAULT_CURATED_DIR });
  assert.deepEqual(problems, []);

  const manifest = JSON.parse(readFileSync(join(DEFAULT_CURATED_DIR, "manifest.json"), "utf8"));
  assert.equal(manifest.skills.length, 26);

  const localSkills = manifest.skills.filter((s) => s.local);
  assert.equal(localSkills.length, 7);

  for (const s of manifest.skills) {
    assert.ok(
      ["MIT", "Apache-2.0", "BSD-3-Clause"].includes(s.license),
      `unexpected license for ${s.name}: ${s.license}`,
    );
    assert.ok(
      !["pdf", "docx", "pptx", "xlsx", "remotion-best-practices"].includes(s.name),
      `forbidden proprietary skill leaked into manifest: ${s.name}`,
    );
    if (!s.local) {
      assert.match(s.commit, /^[0-9a-f]{40}$/, `${s.name} must pin a 40-char SHA`);
    }
  }
});

test("validRel enforces portable ASCII paths and rejects traversal and illegal characters", () => {
  assert.equal(validRel("SKILL.md"), true);
  assert.equal(validRel("references/sub/doc-1.md"), true);
  assert.equal(validRel(""), false);
  assert.equal(validRel("/SKILL.md"), false);
  assert.equal(validRel("../secret.txt"), false);
  assert.equal(validRel("references/../SKILL.md"), false);
  assert.equal(validRel("./SKILL.md"), false);
  assert.equal(validRel("a\\b.md"), false);
  assert.equal(validRel("bad:name.md"), false);
  assert.equal(validRel("中文.md"), false);
  assert.equal(validRel(`${"a/".repeat(16)}x.md`), false);
});

test("readSources rejects forbidden proprietary licenses and non-40-char commits", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-license-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const checkInvalid = (sourcesObj, pattern) => {
    writeFiles(dir, { "sources.json": JSON.stringify(sourcesObj) });
    assert.throws(() => readSources({ curatedDir: dir }), pattern);
  };

  checkInvalid(
    {
      sources: [
        {
          repo: "anthropics/skills",
          commit: "a".repeat(40),
          license: { spdx: "LicenseRef-Anthropic-Proprietary", file: "LICENSE.txt" },
          skills: [{ dir: "skills/pdf", name: "pdf", category: "productivity", hint: "pdf" }],
        },
      ],
    },
    /forbidden proprietary license/,
  );

  checkInvalid(
    {
      sources: [
        {
          repo: "remotion-dev/skills",
          commit: "b".repeat(40),
          license: { spdx: "LicenseRef-Remotion", file: "LICENSE" },
          skills: [{ dir: "skills/remotion", name: "remotion-best-practices", category: "media", hint: "remotion" }],
        },
      ],
    },
    /forbidden proprietary license/,
  );

  checkInvalid(
    {
      sources: [
        {
          repo: "example/gpl-repo",
          commit: "c".repeat(40),
          license: { spdx: "GPL-3.0-only", file: "LICENSE" },
          skills: [{ dir: "skills/demo", name: "demo", category: "productivity", hint: "demo" }],
        },
      ],
    },
    /not in allowed SPDX list/,
  );

  checkInvalid(
    {
      sources: [
        {
          repo: "example/short-sha",
          commit: "deadbeef",
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "skills/demo", name: "demo", category: "productivity", hint: "demo" }],
        },
      ],
    },
    /full 40-char SHA/,
  );
});

test("vendorBundle supports local skills, composite entry + into:references + extras/shared, --sync-local, and tamper detection", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-composite-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const commit = "1".repeat(40);
  writeFiles(dir, {
    "entries/LICENSE": "MIT License\nCopyright (c) Hermes CN\n",
    "entries/meta-one/SKILL.md": "---\nname: meta-one\ndescription: Local skill.\n---\n# Meta\n",
    "entries/composite-entry.md": "---\nname: composite-kit\ndescription: Composite skill.\n---\n# Composite\nSee references/.\n",
    "entries/composite-kit/scripts/helper.py": "print('helper v1')\n",
    "entries/shared-owner/scripts/common.py": "VALUE = 1\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [
            {
              dir: "meta-one",
              name: "meta-one",
              category: "productivity",
              hint: "本地第一方元技能测试",
            },
          ],
        },
        {
          repo: "upstream/pack",
          commit,
          license: { spdx: "Apache-2.0", file: "LICENSE", notice: ["NOTICE"] },
          skills: [
            {
              dir: "skills/pack",
              name: "composite-kit",
              category: "software-development",
              entry: "composite-entry.md",
              into: "references",
              extras: ["scripts"],
              shared: ["shared-owner/scripts/common.py"],
              hint: "组合打包技能测试：入口加 references 上游原文",
            },
          ],
        },
      ],
    }),
  });

  const httpGet = makeFakeGitHub({
    [`upstream/pack@${commit}`]: {
      "LICENSE": "Apache License 2.0\n",
      "NOTICE": "Upstream Notice\n",
      "skills/pack/topic-a/SKILL.md": "# Topic A\n",
      "skills/pack/topic-b.md": "# Topic B\n",
      "skills/pack/ignore.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    },
  });

  const { manifest } = await vendorBundle({ curatedDir: dir, httpGet, quiet: true });
  assert.equal(manifest.skills.length, 2);
  assert.deepEqual(checkBundle({ curatedDir: dir }), []);

  // Verify composite layout: custom SKILL.md at root, upstream files verbatim under references/, extras + shared + LICENSE + NOTICE
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/SKILL.md"), "utf8"),
    "---\nname: composite-kit\ndescription: Composite skill.\n---\n# Composite\nSee references/.\n",
  );
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/references/topic-a/SKILL.md"), "utf8"),
    "# Topic A\n",
  );
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/references/topic-b.md"), "utf8"),
    "# Topic B\n",
  );
  assert.equal(existsSync(join(dir, "vendor/composite-kit/references/ignore.png")), false);
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/scripts/helper.py"), "utf8"),
    "print('helper v1')\n",
  );
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/scripts/common.py"), "utf8"),
    "VALUE = 1\n",
  );
  assert.equal(readFileSync(join(dir, "vendor/composite-kit/LICENSE"), "utf8"), "Apache License 2.0\n");
  assert.equal(readFileSync(join(dir, "vendor/composite-kit/NOTICE"), "utf8"), "Upstream Notice\n");

  // Editing local entry makes checkBundle fail until --sync-local runs
  writeFileSync(
    join(dir, "entries/meta-one/SKILL.md"),
    "---\nname: meta-one\ndescription: Local skill v2.\n---\n# Meta v2\n",
  );
  writeFileSync(
    join(dir, "entries/composite-kit/scripts/helper.py"),
    "print('helper v2')\n",
  );
  const drift = checkBundle({ curatedDir: dir });
  assert.ok(drift.some((p) => p.includes("meta-one")), `expected meta-one drift: ${drift}`);
  assert.ok(drift.some((p) => p.includes("composite-kit")), `expected composite-kit drift: ${drift}`);

  // Offline --sync-local refreshes local + composite entry without touching network
  syncLocalBundle({ curatedDir: dir });
  assert.deepEqual(checkBundle({ curatedDir: dir }), []);
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/scripts/helper.py"), "utf8"),
    "print('helper v2')\n",
  );

  // Tampering an upstream vendored file is caught by both checkBundle and syncLocalBundle
  writeFileSync(join(dir, "vendor/composite-kit/references/topic-b.md"), "# Tampered\n");
  const tampered = checkBundle({ curatedDir: dir });
  assert.ok(tampered.some((p) => p.includes("sha256 mismatch")), `expected sha256 mismatch: ${tampered}`);
  assert.throws(() => syncLocalBundle({ curatedDir: dir }), /upstream file modified/);
});

test("vendorBundle enforces per-file and total size caps and contentHash determinism", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-limits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFiles(dir, {
    "entries/LICENSE": "MIT\n",
    "entries/big-one/SKILL.md": "x".repeat(500),
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "big-one", name: "big-one", category: "productivity", hint: "cap test" }],
        },
      ],
    }),
  });

  await assert.rejects(
    () => vendorBundle({ curatedDir: dir, maxFileBytes: 100, quiet: true }),
    /exceeds 100 bytes/,
  );

  await assert.rejects(
    () => vendorBundle({ curatedDir: dir, maxTotalBytes: 200, quiet: true }),
    /exceeds 200 bytes/,
  );

  // Order-independence of contentHash
  const h1 = contentHash([
    { path: "b.md", data: Buffer.from("beta") },
    { path: "a.md", data: Buffer.from("alpha") },
  ]);
  const h2 = contentHash([
    { path: "a.md", data: Buffer.from("alpha") },
    { path: "b.md", data: Buffer.from("beta") },
  ]);
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);
});
